import { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { QboApiError, QboClient } from "@/lib/qbo/client";
import type { QboCustomField } from "@/lib/inventory/purchase-orders";
import { getAccessToken } from "@/lib/qbo/connection";
import {
  ALREADY_REGISTERED,
  NOT_REGISTERED,
  parseTrackInfo,
  splitTrackingNumbers,
  Track17Client,
  TRACK17_BATCH,
  track17Key,
} from "./track17";

// One shipments sync:
// 1. Reads QuickBooks invoices dated in the last SHIPMENT_LOOKBACK_DAYS and
//    keeps one row per tracking number in their Tracking no. field (rows for
//    numbers removed from an invoice, or invoices gone from the window, are dropped).
// 2. Registers new numbers with 17TRACK (once each; registration uses quota).
// 3. Asks 17TRACK for the status and estimated delivery date of every number
//    not yet delivered. Delivered numbers aren't asked again.
// The hourly cron and the admin's Refresh shipments both call runShipmentSync();
// a unique index on shipment_sync_runs lets only one run at a time. Without a
// 17TRACK key, steps 2 and 3 are skipped and the tab still lists the numbers.

export const SHIPMENT_LOOKBACK_DAYS = 60;
/** A refused number is offered to 17TRACK again after this long (an invoice may have been corrected). */
export const RETRY_REFUSED_MS = 24 * 60 * 60 * 1000;
export const ABANDONED_AFTER_MS = 10 * 60 * 1000;

export interface QboShippedInvoice {
  Id: string;
  DocNumber?: string;
  TxnDate?: string;
  CustomerRef?: { value?: string; name?: string };
  ShipDate?: string;
  TrackingNum?: string;
  ShipMethodRef?: { value?: string; name?: string };
  CustomField?: QboCustomField[];
  /** "Note to customer" on the invoice form. */
  CustomerMemo?: { value?: string };
}

/** A custom field holding the customer's PO number: "P.O. Number", "PO #", "Customer PO", "Purchase Order"… */
const PO_FIELD = /(^|[^a-z])p\.?\s*o\.?(?![a-z])|purchase\s*order/i;

/** A leading "PO#", "P.O. No.:", "Customer PO -" label, dropped from the note. */
const PO_LABEL = /^(?:customer\s*)?(?:p\.?\s*o\.?(?![a-z])|purchase\s*order)\s*(?:#|no\.?|num(?:ber)?)?\s*[:#-]?\s*/i;

/**
 * The customer's PO number from the invoice's "Note to customer", where
 * Remedium writes it: the note's first non-empty line, less any "PO#" label.
 */
export function poFromNote(note: string | null | undefined): string | null {
  const line = (note ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (!line) return null;
  const po = line.replace(PO_LABEL, "").trim() || line;
  return po.slice(0, 60);
}

/** The customer's PO number: from "Note to customer", else a custom field named like "P.O. Number". */
export function customerPoOf(inv: QboShippedInvoice): string | null {
  const fromNote = poFromNote(inv.CustomerMemo?.value);
  if (fromNote) return fromNote;
  const f = (inv.CustomField ?? []).find((c) => PO_FIELD.test(c.Name ?? "") && !/track/i.test(c.Name ?? "") && c.StringValue?.trim());
  return f?.StringValue?.trim().slice(0, 100) ?? null;
}

/** The invoice's tracking text: the built-in Tracking no. field, plus any custom field named like "Tracking". */
export function trackingText(inv: QboShippedInvoice): string {
  const custom = (inv.CustomField ?? []).filter((f) => /track/i.test(f.Name ?? "") && f.StringValue?.trim()).map((f) => f.StringValue!.trim());
  return [inv.TrackingNum?.trim(), ...custom].filter(Boolean).join(", ");
}

/** The 17TRACK carrier for an invoice's Ship via: the mapping whose text it contains (longest wins). */
export function carrierFor(shipVia: string | null, mappings: { match: string; carrierKey: number }[]): number | null {
  const via = (shipVia ?? "").toLowerCase();
  if (!via) return null;
  let best: { match: string; carrierKey: number } | null = null;
  for (const m of mappings) {
    const t = m.match.trim().toLowerCase();
    if (t && via.includes(t) && (!best || t.length > best.match.length)) best = { match: t, carrierKey: m.carrierKey };
  }
  return best?.carrierKey ?? null;
}

export interface ShipmentKey {
  invoiceQboId: string;
  trackingNumber: string;
  docNumber: string | null;
  customerPo: string | null;
  customerName: string | null;
  txnDate: string;
  shipDate: string | null;
  shipVia: string | null;
}

/** One row per (invoice, tracking number). */
export function shipmentKeys(invoices: QboShippedInvoice[]): ShipmentKey[] {
  const out: ShipmentKey[] = [];
  for (const inv of invoices) {
    if (!inv.TxnDate) continue;
    for (const n of splitTrackingNumbers(trackingText(inv))) {
      out.push({
        invoiceQboId: inv.Id,
        trackingNumber: n,
        docNumber: inv.DocNumber ?? null,
        customerPo: customerPoOf(inv),
        customerName: inv.CustomerRef?.name ?? null,
        txnDate: inv.TxnDate.slice(0, 10),
        shipDate: inv.ShipDate ? inv.ShipDate.slice(0, 10) : null,
        shipVia: (inv.ShipMethodRef?.name || inv.ShipMethodRef?.value || "").trim() || null,
      });
    }
  }
  return out;
}

export interface ShipmentSyncOptions {
  /** "cron", or the email of the admin who pressed Refresh shipments. */
  trigger: string;
  /** Test seams. */
  fetchImpl?: typeof fetch;
  trackFetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  pageSize?: number;
  env?: Record<string, string | undefined>;
}

export type ShipmentSyncResult =
  | { status: "busy"; runningSince: Date }
  | { status: "succeeded" | "failed"; runId: bigint; shipments: number; note: string | null; error: string | null };

const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const day = (d: string) => new Date(`${d}T00:00:00Z`);

export async function runShipmentSync(opts: ShipmentSyncOptions): Promise<ShipmentSyncResult> {
  const now = opts.now ?? (() => new Date());
  await prisma.shipmentSyncRun.updateMany({
    where: { status: "running", startedAt: { lt: new Date(now().getTime() - ABANDONED_AFTER_MS) } },
    data: { status: "failed", finishedAt: now(), error: "Abandoned: the run stopped without finishing (timed out or crashed)." },
  });
  let runId: bigint;
  try {
    runId = (await prisma.shipmentSyncRun.create({ data: { triggeredBy: opts.trigger, startedAt: now() } })).id;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const running = await prisma.shipmentSyncRun.findFirst({ where: { status: "running" } });
      return { status: "busy", runningSince: running?.startedAt ?? now() };
    }
    throw err;
  }

  try {
    // 1. Tracking numbers from QuickBooks invoices.
    const conn = await getAccessToken({ fetchImpl: opts.fetchImpl, now });
    let token = conn.accessToken;
    const qbo = new QboClient({
      realmId: conn.realmId,
      apiBase: conn.apiBase,
      fetchImpl: opts.fetchImpl,
      sleep: opts.sleep,
      pageSize: opts.pageSize,
      getToken: async (force) => {
        if (force) token = (await getAccessToken({ force: true, fetchImpl: opts.fetchImpl, now })).accessToken;
        return token;
      },
    });
    const since = new Date(now().getTime() - SHIPMENT_LOOKBACK_DAYS * 86_400_000).toISOString().slice(0, 10);
    const invoices: QboShippedInvoice[] = [];
    const where = `TxnDate >= '${since}'`;
    let enhanced = true;
    try {
      // Every custom field too, in case tracking numbers are kept in one.
      for await (const page of qbo.queryAll<QboShippedInvoice>("Invoice", where, "", { include: "enhancedAllCustomFields" })) invoices.push(...page);
    } catch (e) {
      if (!(e instanceof QboApiError) || e.status !== 400) throw e;
      enhanced = false;
      invoices.length = 0;
      for await (const page of qbo.queryAll<QboShippedInvoice>("Invoice", where)) invoices.push(...page);
    }
    const keys = shipmentKeys(invoices);
    const withTracking = new Set(keys.map((k) => k.invoiceQboId)).size;

    const existing = await prisma.shipment.findMany({ select: { invoiceQboId: true, trackingNumber: true } });
    const wanted = new Set(keys.map((k) => `${k.invoiceQboId}\u0000${k.trackingNumber}`));
    const stale = existing.filter((e) => !wanted.has(`${e.invoiceQboId}\u0000${e.trackingNumber}`));
    for (const part of chunks(stale, 200)) {
      await prisma.shipment.deleteMany({ where: { OR: part.map((s) => ({ invoiceQboId: s.invoiceQboId, trackingNumber: s.trackingNumber })) } });
    }
    for (const part of chunks(keys, 50)) {
      await prisma.$transaction(
        part.map((k) => {
          const fields = {
            docNumber: k.docNumber,
            customerPo: k.customerPo,
            customerName: k.customerName,
            txnDate: day(k.txnDate),
            shipDate: k.shipDate ? day(k.shipDate) : null,
            shipVia: k.shipVia,
          };
          return prisma.shipment.upsert({
            where: { invoiceQboId_trackingNumber: { invoiceQboId: k.invoiceQboId, trackingNumber: k.trackingNumber } },
            create: { invoiceQboId: k.invoiceQboId, trackingNumber: k.trackingNumber, ...fields },
            update: fields,
          });
        }),
      );
    }
    // A number already tracked on another invoice row needs no new registration.
    const known = await prisma.shipment.findMany({ where: { registered: true }, select: { trackingNumber: true }, distinct: ["trackingNumber"] });
    if (known.length) {
      await prisma.shipment.updateMany({ where: { registered: false, trackingNumber: { in: known.map((k) => k.trackingNumber) } }, data: { registered: true, error: null } });
    }

    const builtIn = invoices.filter((i) => i.TrackingNum?.trim()).length;
    const withNote = invoices.filter((i) => i.CustomerMemo?.value?.trim());
    const fieldNames = [...new Set(invoices.flatMap((i) => (i.CustomField ?? []).filter((f) => f.StringValue?.trim()).map((f) => f.Name || "?")))];
    // Every custom field QuickBooks sent, filled or not, with its type: to trace a field that never comes through.
    const allFields = [...new Set(invoices.flatMap((i) => (i.CustomField ?? []).map((f) => `${f.Name || `#${f.DefinitionId ?? "?"}`} (${f.Type ?? "?"})`)))];
    const notes = [
      `${invoices.length} invoices since ${since}, ${withTracking} with tracking numbers (${builtIn} in Tracking no.), ${new Set(keys.map((k) => k.trackingNumber)).size} numbers`,
      `${withNote.length} with a Note to customer${withNote.length ? ` (e.g. ${withNote.slice(0, 3).map((i) => JSON.stringify(i.CustomerMemo!.value!.trim().slice(0, 40))).join(", ")})` : ""}`,
      `invoice custom fields in use: ${fieldNames.length ? fieldNames.slice(0, 6).join(", ") : "none"}`,
      `custom fields QuickBooks sent: ${allFields.length ? allFields.slice(0, 10).join(", ") : "none"}${enhanced ? "" : " (all-fields request refused; legacy fields only)"}`,
    ];
    const key = track17Key(opts.env);
    if (!key) {
      notes.push("17TRACK key not set (TRACK17_API_KEY), so no delivery dates");
    } else {
      const t17 = new Track17Client(key, { fetchImpl: opts.trackFetch, sleep: opts.sleep });

      // Which 17TRACK carrier each number belongs to, from its invoices' Ship via.
      const mappings = await prisma.carrierMapping.findMany();
      const rows = await prisma.shipment.findMany({
        select: { trackingNumber: true, shipVia: true, registered: true, error: true, checkedAt: true, carrierKey: true, triedCarrierKey: true, status: true },
      });
      const byNumber = new Map<string, (typeof rows)[number] & { wanted: number | null }>();
      for (const r of rows) {
        const prev = byNumber.get(r.trackingNumber);
        const wanted = prev?.wanted ?? carrierFor(r.shipVia, mappings);
        byNumber.set(r.trackingNumber, { ...(prev ?? r), wanted });
      }
      const numbers = [...byNumber.values()];

      // 2. Register numbers 17TRACK doesn't know yet: new ones, refused ones after a day,
      //    and refused ones whose carrier mapping has changed since.
      const retryBefore = new Date(now().getTime() - RETRY_REFUSED_MS);
      const toRegister = numbers.filter(
        (n) => !n.registered && (n.error === null || n.checkedAt === null || n.checkedAt < retryBefore || n.wanted !== n.triedCarrierKey),
      );
      let registered = 0;
      let refused = 0;
      for (const batch of chunks(toRegister, TRACK17_BATCH)) {
        const wantedOf = new Map(batch.map((n) => [n.trackingNumber, n.wanted]));
        const r = await t17.register(batch.map((n) => ({ number: n.trackingNumber, carrier: n.wanted })));
        for (const a of r.accepted) {
          const wanted = wantedOf.get(a.number) ?? null;
          await prisma.shipment.updateMany({
            where: { trackingNumber: a.number },
            data: { registered: true, error: null, carrierKey: a.carrier || wanted, triedCarrierKey: wanted },
          });
          registered++;
        }
        for (const x of r.rejected) {
          const wanted = wantedOf.get(x.number) ?? null;
          if (x.error?.code === ALREADY_REGISTERED) {
            await prisma.shipment.updateMany({ where: { trackingNumber: x.number }, data: { registered: true, error: null, triedCarrierKey: wanted } });
            registered++;
            continue;
          }
          refused++;
          await prisma.shipment.updateMany({
            where: { trackingNumber: x.number },
            data: { error: (x.error?.message || `refused (code ${x.error?.code ?? "?"})`).slice(0, 300), checkedAt: now(), triedCarrierKey: wanted },
          });
        }
      }

      // 2b. Numbers 17TRACK registered under another carrier than Ship via says: move them.
      const toMove = numbers.filter((n) => n.registered && n.wanted && n.carrierKey && n.carrierKey !== n.wanted && n.status !== "Delivered");
      let moved = 0;
      for (const batch of chunks(toMove, TRACK17_BATCH)) {
        const r = await t17.changeCarrier(batch.map((n) => ({ number: n.trackingNumber, from: n.carrierKey!, to: n.wanted! })));
        const wantedOf = new Map(batch.map((n) => [n.trackingNumber, n.wanted!]));
        for (const a of r.accepted) {
          await prisma.shipment.updateMany({ where: { trackingNumber: a.number }, data: { carrierKey: wantedOf.get(a.number), status: null, checkedAt: null } });
          moved++;
        }
      }

      // 3. Status and estimated delivery for every number not yet delivered.
      const toCheck = await prisma.shipment.findMany({
        where: { registered: true, OR: [{ status: null }, { status: { not: "Delivered" } }] },
        select: { trackingNumber: true, carrierKey: true },
        distinct: ["trackingNumber"],
      });
      let updated = 0;
      let waiting = 0;
      for (const batch of chunks(toCheck, TRACK17_BATCH)) {
        const r = await t17.getTrackInfo(batch.map((n) => ({ number: n.trackingNumber, carrier: n.carrierKey })));
        for (const a of r.accepted) {
          const p = parseTrackInfo(a.track_info);
          await prisma.shipment.updateMany({
            where: { trackingNumber: a.number },
            data: {
              status: p.status,
              subStatus: p.subStatus,
              carrier: p.carrier,
              ...(a.carrier ? { carrierKey: a.carrier } : {}),
              etaFrom: p.etaFrom ? day(p.etaFrom) : null,
              etaTo: p.etaTo ? day(p.etaTo) : null,
              lastEvent: p.lastEvent,
              lastLocation: p.lastLocation,
              lastEventAt: p.lastEventAt,
              deliveredAt: p.deliveredAt,
              checkedAt: now(),
              error: null,
            },
          });
          updated++;
        }
        for (const x of r.rejected) {
          // 17TRACK lost the registration: register it again next run. Anything else
          // ("No tracking information at this time") means 17TRACK hasn't heard from
          // the carrier yet: the number stays registered and is asked about again next run.
          const data =
            x.error?.code === NOT_REGISTERED
              ? { registered: false, error: null }
              : { error: null, checkedAt: now(), subStatus: (x.error?.message || "No tracking information yet").slice(0, 200) };
          await prisma.shipment.updateMany({ where: { trackingNumber: x.number }, data });
          waiting++;
        }
      }
      if (moved) notes.push(`${moved} moved to the carrier Ship via names`);
      notes.push(`${registered} registered with 17TRACK${refused ? `, ${refused} refused` : ""}, ${updated} updated${waiting ? `, ${waiting} with no carrier information yet` : ""}`);
    }

    const note = notes.join("; ");
    await prisma.shipmentSyncRun.update({ where: { id: runId }, data: { status: "succeeded", finishedAt: now(), shipments: keys.length, note } });
    await audit(opts.trigger, "shipment_sync_succeeded", { runId: runId.toString(), shipments: keys.length });
    return { status: "succeeded", runId, shipments: keys.length, note, error: null };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await prisma.shipmentSyncRun.update({ where: { id: runId }, data: { status: "failed", finishedAt: now(), error: error.slice(0, 1000) } });
    await audit(opts.trigger, "shipment_sync_failed", { runId: runId.toString(), error: error.slice(0, 300) });
    return { status: "failed", runId, shipments: 0, note: null, error };
  }
}
