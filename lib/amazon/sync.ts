import { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { syncStartDate } from "@/lib/sync/run";
import { financeLines, parseOrdersReport, type AmazonFinanceLine, type AmazonOrderLine } from "./parse";
import { ORDERS_REPORT, SpApiClient, spApiCreds } from "./spapi";
import { addressOf, shipmentRows, VeeqoClient, veeqoKey, type VeeqoShipmentRow } from "./veeqo";

// One Amazon sync run (hourly cron, or Refresh Amazon now on the admin page),
// working within a time budget and picking up where the last run stopped:
//
// * Veeqo: shipped orders updated since the last run (first run: the last
//   VEEQO_FIRST_DAYS days), one row per shipment with carrier and tracking.
// * Orders: Seller Central's all-orders report, by last-update date, in windows
//   of up to 30 days from SYNC_START_DATE. A report is requested, then read when
//   Amazon has it ready (this run or the next); each order's rows are replaced.
// * Finances: financial events (charges, fees, refunds) by posted date, in
//   7-day windows; each run first re-reads from the window holding the point
//   3 days back, since Amazon posts some events late. A window's rows are replaced.
//
// A feed whose credentials aren't set is skipped. One run at a time.

export const ORDERS_WINDOW_MS = 30 * 86_400_000;
export const FINANCE_WINDOW_MS = 7 * 86_400_000;
export const FINANCE_REREAD_MS = 3 * 86_400_000;
export const ORDERS_OVERLAP_MS = 3_600_000;
export const VEEQO_FIRST_DAYS = 120;
export const ABANDONED_AFTER_MS = 15 * 60_000;
/** Amazon wants report and event windows to end a little before now. */
const SETTLE_MS = 5 * 60_000;

export interface AmazonSyncOptions {
  trigger: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  env?: Record<string, string | undefined>;
  /** How long a run may work before stopping for the next one. */
  budgetMs?: number;
  /** Wait between report status checks. */
  pollMs?: number;
}

export type AmazonSyncResult =
  | { status: "busy"; runningSince: Date }
  | { status: "succeeded" | "failed"; runId: bigint; note: string | null; error: string | null };

const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
const minDate = (a: Date, b: Date) => (a < b ? a : b);
const maxDate = (a: Date, b: Date) => (a > b ? a : b);

async function getState(stream: string, initial: Date) {
  return (await prisma.amazonSyncState.findUnique({ where: { stream } })) ?? (await prisma.amazonSyncState.create({ data: { stream, cursor: initial } }));
}

export async function runAmazonSync(opts: AmazonSyncOptions): Promise<AmazonSyncResult> {
  const now = opts.now ?? (() => new Date());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const env = opts.env ?? process.env;
  const started = now().getTime();
  const budget = opts.budgetMs ?? 240_000;
  const timeLeft = () => budget - (now().getTime() - started);

  await prisma.amazonSyncRun.updateMany({
    where: { status: "running", startedAt: { lt: new Date(now().getTime() - ABANDONED_AFTER_MS) } },
    data: { status: "failed", finishedAt: now(), error: "Abandoned: the run stopped without finishing (timed out or crashed)." },
  });
  let runId: bigint;
  try {
    runId = (await prisma.amazonSyncRun.create({ data: { triggeredBy: opts.trigger, startedAt: now() } })).id;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const running = await prisma.amazonSyncRun.findFirst({ where: { status: "running" } });
      return { status: "busy", runningSince: running?.startedAt ?? now() };
    }
    throw err;
  }

  const notes: string[] = [];
  const errors: string[] = [];
  const start = day(syncStartDate(env.SYNC_START_DATE));

  // Veeqo.
  const vKey = veeqoKey(env);
  if (!vKey) notes.push("Veeqo: key not set");
  else {
    try {
      notes.push(`Veeqo: ${await syncVeeqo(new VeeqoClient(vKey, { fetchImpl: opts.fetchImpl, sleep }), now)}`);
    } catch (e) {
      errors.push(`Veeqo: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const creds = spApiCreds(env);
  if (!creds) notes.push("Amazon: credentials not set");
  else {
    const sp = new SpApiClient(creds, { fetchImpl: opts.fetchImpl, sleep, now });
    try {
      notes.push(`Amazon orders: ${await syncOrders(sp, start, now, () => timeLeft() - 60_000, sleep, opts.pollMs ?? 10_000)}`);
    } catch (e) {
      errors.push(`Amazon orders: ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      notes.push(`Amazon finances: ${await syncFinances(sp, start, now, timeLeft)}`);
    } catch (e) {
      errors.push(`Amazon finances: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const note = notes.join("; ") || null;
  const error = errors.length ? errors.join("; ").slice(0, 1000) : null;
  const status = error ? "failed" : "succeeded";
  await prisma.amazonSyncRun.update({ where: { id: runId }, data: { status, finishedAt: now(), note, error } });
  await audit(opts.trigger, status === "succeeded" ? "amazon_sync_succeeded" : "amazon_sync_failed", { runId: runId.toString(), ...(error ? { error: error.slice(0, 300) } : {}) });
  return { status, runId, note, error };
}

/** Shipped Veeqo orders updated since the cursor; each order's shipment rows are replaced. */
async function syncVeeqo(client: VeeqoClient, now: () => Date): Promise<string> {
  const runAt = now();
  const state = await getState("veeqo", new Date(runAt.getTime() - VEEQO_FIRST_DAYS * 86_400_000));
  const since = new Date(state.cursor.getTime() - ORDERS_OVERLAP_MS);
  let orders = 0;
  let rows = 0;
  let withAddress = 0;
  // Which ship-to fields Veeqo sends, to trace a missing name or address.
  const fields = new Set<string>();
  for await (const page of client.shippedOrders(since)) {
    const all: VeeqoShipmentRow[] = page.flatMap(shipmentRows);
    const ids = page.map((o) => String(o.id));
    await prisma.$transaction([
      prisma.veeqoShipment.deleteMany({ where: { veeqoOrderId: { in: ids } } }),
      prisma.veeqoShipment.createMany({ data: all }),
    ]);
    orders += page.length;
    rows += all.length;
    withAddress += all.filter((r) => r.shipToAddress).length;
    for (const o of page) {
      const a = addressOf(o);
      for (const [k, v] of Object.entries(a ?? {})) if (v !== null && v !== "" && typeof v !== "object") fields.add(k);
    }
  }
  await prisma.amazonSyncState.update({ where: { stream: "veeqo" }, data: { cursor: runAt } });
  const addr = orders ? `; ${withAddress} with a ship-to address; ship-to fields sent: ${fields.size ? [...fields].sort().slice(0, 15).join(", ") : "none"}` : "";
  return `${orders} shipped orders read (${rows} shipments)${addr}`;
}

async function storeOrders(rows: AmazonOrderLine[]) {
  const ids = [...new Set(rows.map((r) => r.orderId))];
  for (let i = 0; i < ids.length; i += 500) {
    const part = new Set(ids.slice(i, i + 500));
    const data = rows.filter((r) => part.has(r.orderId));
    await prisma.$transaction([
      prisma.amazonOrderLine.deleteMany({ where: { orderId: { in: [...part] } } }),
      prisma.amazonOrderLine.createMany({ data }),
    ]);
  }
  return ids.length;
}

/** Requests and reads all-orders reports, window by window, while time allows. */
async function syncOrders(sp: SpApiClient, start: Date, now: () => Date, timeLeft: () => number, sleep: (ms: number) => Promise<void>, pollMs: number): Promise<string> {
  let state = await getState("orders", start);
  let orders = 0;
  let windows = 0;
  let waiting = false;
  while (timeLeft() > 0) {
    if (state.pendingReportId) {
      const r = await sp.getReport(state.pendingReportId);
      if (r.processingStatus === "IN_QUEUE" || r.processingStatus === "IN_PROGRESS") {
        if (timeLeft() <= pollMs) {
          waiting = true;
          break;
        }
        await sleep(pollMs);
        continue;
      }
      if (r.processingStatus === "FATAL") {
        // Ask again next run for the same window.
        state = await prisma.amazonSyncState.update({ where: { stream: "orders" }, data: { pendingReportId: null, pendingFrom: null, pendingTo: null } });
        throw new Error(`Amazon couldn't build the orders report for ${state.cursor.toISOString().slice(0, 10)} onward; it will be requested again next run.`);
      }
      // DONE, or CANCELLED (Amazon's answer when the window has no orders).
      if (r.processingStatus === "DONE" && r.reportDocumentId) orders += await storeOrders(parseOrdersReport(await sp.reportText(r.reportDocumentId)));
      state = await prisma.amazonSyncState.update({
        where: { stream: "orders" },
        data: { cursor: state.pendingTo ?? state.cursor, pendingReportId: null, pendingFrom: null, pendingTo: null },
      });
      windows++;
      continue;
    }
    const until = new Date(now().getTime() - SETTLE_MS);
    if (state.cursor >= until) break;
    const from = maxDate(start, new Date(state.cursor.getTime() - ORDERS_OVERLAP_MS));
    const to = minDate(until, new Date(state.cursor.getTime() + ORDERS_WINDOW_MS));
    const reportId = await sp.createReport(ORDERS_REPORT, from, to);
    state = await prisma.amazonSyncState.update({ where: { stream: "orders" }, data: { pendingReportId: reportId, pendingFrom: from, pendingTo: to } });
  }
  const upTo = state.cursor.toISOString().slice(0, 10);
  return `${orders} orders updated from ${windows} report${windows === 1 ? "" : "s"}; read up to ${upTo}${waiting ? " (a report is still being prepared by Amazon)" : ""}`;
}

async function storeFinances(from: Date, to: Date, lines: AmazonFinanceLine[]) {
  await prisma.$transaction(async (tx) => {
    await tx.amazonFinanceLine.deleteMany({ where: { postedDate: { gte: from, lt: to } } });
    // Anything Amazon dates outside the window asked for is kept inside it, so a re-read replaces it.
    const inWindow = lines.map((l) => ({ ...l, postedDate: l.postedDate < from || l.postedDate >= to ? from : l.postedDate }));
    for (let i = 0; i < inWindow.length; i += 1000) await tx.amazonFinanceLine.createMany({ data: inWindow.slice(i, i + 1000) });
  }, { timeout: 60_000 });
}

/**
 * Financial events, window by window, re-reading the last few days first.
 * Windows sit on a fixed 7-day grid from the start date, so a re-read always
 * starts where an earlier window started. That matters for the few events with
 * no posted date (service fees, e.g. the monthly subscription): they're dated at
 * their window's start, and re-reading from a grid line replaces them cleanly.
 */
async function syncFinances(sp: SpApiClient, start: Date, now: () => Date, timeLeft: () => number): Promise<string> {
  const state = await getState("finances", start);
  const gridFloor = (t: Date) => new Date(start.getTime() + Math.floor((t.getTime() - start.getTime()) / FINANCE_WINDOW_MS) * FINANCE_WINDOW_MS);
  let cursor = maxDate(start, gridFloor(new Date(state.cursor.getTime() - FINANCE_REREAD_MS)));
  let lines = 0;
  while (timeLeft() > 30_000) {
    const until = new Date(now().getTime() - SETTLE_MS);
    if (cursor >= until) break;
    const to = minDate(until, new Date(gridFloor(cursor).getTime() + FINANCE_WINDOW_MS));
    const got: AmazonFinanceLine[] = [];
    let token: string | undefined;
    do {
      const page = await sp.listFinancialEvents(cursor, to, token);
      got.push(...financeLines(page.payload?.FinancialEvents ?? {}, cursor));
      token = page.payload?.NextToken || undefined;
    } while (token);
    await storeFinances(cursor, to, got);
    lines += got.length;
    cursor = to;
    if (cursor > state.cursor) await prisma.amazonSyncState.update({ where: { stream: "finances" }, data: { cursor } });
  }
  return `${lines} money lines read; read up to ${maxDate(cursor, state.cursor).toISOString().slice(0, 10)}`;
}
