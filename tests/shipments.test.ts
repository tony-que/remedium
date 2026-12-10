import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/db";
import { saveConnection } from "@/lib/qbo/connection";
import type { QboDoc } from "@/lib/qbo/mappers";
import { carrierFor, customerPoOf, poFromNote, runShipmentSync, shipmentKeys } from "@/lib/shipments/sync";
import { shipmentRows, stateOf } from "@/lib/shipments/queries";
import { ALREADY_REGISTERED, parseTrackInfo, splitTrackingNumbers, type Track17Info } from "@/lib/shipments/track17";
import { FakeQbo } from "./helpers/fake-qbo";

// Shipments: tracking numbers from QuickBooks invoices, status and estimated delivery from a fake 17TRACK.

describe("splitTrackingNumbers", () => {
  it.each([
    [null, []],
    ["", []],
    ["1Z999AA10123456784", ["1Z999AA10123456784"]],
    ["1z 999 aa1 01 2345 6784", ["1Z999AA10123456784"]],
    ["1Z999AA10123456784, 772899181234", ["1Z999AA10123456784", "772899181234"]],
    ["9400111899223197428490 9400111899223197428491", ["9400111899223197428490", "9400111899223197428491"]],
    ["772899181234; 772899181234", ["772899181234"]],
    ["N/A", []],
    ["pending", []],
  ] as const)("reads %j", (raw, want) => {
    expect(splitTrackingNumbers(raw)).toEqual(want);
  });
});

describe("parseTrackInfo", () => {
  it("keeps status, carrier, latest scan and the estimated delivery window", () => {
    const info: Track17Info = {
      latest_status: { status: "InTransit", sub_status: "InTransit_Other" },
      latest_event: { time_iso: "2026-11-18T09:30:00-06:00", time_utc: "2026-11-18T15:30:00Z", description: "Departed facility", location: "Memphis, TN" },
      time_metrics: { estimated_delivery_date: { from: "2026-11-20T00:00:00-06:00", to: "2026-11-21T23:59:00-06:00" } },
      tracking: { providers: [{ provider: { name: "FedEx" } }] },
    };
    expect(parseTrackInfo(info)).toEqual({
      status: "InTransit",
      subStatus: "InTransit_Other",
      carrier: "FedEx",
      etaFrom: "2026-11-20",
      etaTo: "2026-11-21",
      lastEvent: "Departed facility",
      lastLocation: "Memphis, TN",
      lastEventAt: new Date("2026-11-18T15:30:00Z"),
      deliveredAt: null,
    });
  });

  it("copes with missing pieces and marks delivery", () => {
    const p = parseTrackInfo({ latest_status: { status: "Delivered" }, latest_event: { time_iso: "2026-11-18T10:00:00Z" }, time_metrics: null });
    expect(p).toMatchObject({ status: "Delivered", etaFrom: null, etaTo: null, carrier: null, deliveredAt: new Date("2026-11-18T10:00:00Z") });
    expect(parseTrackInfo(undefined).status).toBeNull();
  });
});

describe("stateOf", () => {
  it.each([
    ["Delivered", "2026-11-01", "delivered"],
    ["Exception", null, "problem"],
    ["DeliveryFailure", null, "problem"],
    ["InTransit", "2026-11-19", "late"],
    ["InTransit", "2026-11-20", "transit"],
    ["OutForDelivery", "2026-11-20", "out"],
    ["InfoReceived", null, "transit"],
    ["NotFound", null, "pending"],
    [null, null, "pending"],
  ] as const)("%s with ETA %s is %s", (status, eta, want) => {
    expect(stateOf(status, eta, "2026-11-20")).toBe(want);
  });
});

describe("carrierFor", () => {
  const maps = [
    { match: "AAA Cooper", carrierKey: 100343 },
    { match: "Estes", carrierKey: 1 },
    { match: "Estes Express", carrierKey: 2 },
  ];
  it.each([
    ["AAA Cooper", 100343],
    ["aaa cooper transportation", 100343],
    ["LTL - Estes Express Lines", 2],
    ["UPS Ground", null],
    [null, null],
  ] as const)("%s → %s", (via, want) => {
    expect(carrierFor(via, maps)).toBe(want);
  });
});

describe("poFromNote", () => {
  it.each([
    [undefined, null],
    ["", null],
    ["   \n  ", null],
    ["4500123", "4500123"],
    ["  MERCY-88812  ", "MERCY-88812"],
    ["PO# 4500123", "4500123"],
    ["P.O. 4500123", "4500123"],
    ["PO Number: 4500-123", "4500-123"],
    ["Customer PO #4500123", "4500123"],
    ["VERBAL - Jane\nThank you for your business!", "VERBAL - Jane"],
    ["\n4500123", "4500123"],
    ["PO#", "PO#"],
  ] as const)("reads %j", (note, want) => {
    expect(poFromNote(note)).toBe(want);
  });

  it("prefers Note to customer over a custom field", () => {
    expect(customerPoOf({ Id: "1", CustomerMemo: { value: "PO# 777123" }, CustomField: [{ Name: "PO #", StringValue: "1" }] })).toBe("777123");
  });
});

describe("customerPoOf", () => {
  it.each([
    ["P.O. Number", "4500123"],
    ["PO #", "4500123"],
    ["Customer PO", "4500123"],
    ["PO Number", "4500123"],
    ["Purchase Order", "4500123"],
    ["Sales Rep", null],
    ["Port", null],
    ["Tracking PO", null],
  ] as const)("reads a field named %s", (name, want) => {
    expect(customerPoOf({ Id: "1", CustomField: [{ Name: name, StringValue: " 4500123 " }] })).toBe(want);
  });
});

describe("shipmentKeys", () => {
  it("makes one row per number, from Tracking no. or a custom tracking field, and reads ship date and ship via", () => {
    const keys = shipmentKeys([
      { Id: "1", DocNumber: "1001", TxnDate: "2026-11-01", CustomerRef: { value: "c1", name: "Mercy" }, ShipDate: "2026-11-02", ShipMethodRef: { value: "UPS", name: "UPS" }, TrackingNum: "1Z999AA10123456784, 1Z999AA10123456785" },
      { Id: "2", TxnDate: "2026-11-01" },
      { Id: "3", TxnDate: "2026-11-01", CustomField: [{ Name: "Tracking Number", StringValue: "9400111899223197428490" }, { Name: "PO", StringValue: "12345678" }] },
    ]);
    expect(keys.map((k) => [k.invoiceQboId, k.trackingNumber, k.shipVia, k.shipDate])).toEqual([
      ["1", "1Z999AA10123456784", "UPS", "2026-11-02"],
      ["1", "1Z999AA10123456785", "UPS", "2026-11-02"],
      ["3", "9400111899223197428490", null, null],
    ]);
  });
});

// ---------------------------------------------------------------------------

const qbo = new FakeQbo();
const TABLES = Prisma.sql`TRUNCATE shipments, shipment_sync_runs, qbo_connection, audit_log RESTART IDENTITY CASCADE`;

/** A fake 17TRACK: knows which numbers are registered and what to report for each. */
class Fake17 {
  registered = new Set<string>();
  info = new Map<string, Track17Info>();
  invalid = new Set<string>();
  /** PRO numbers 17TRACK only accepts with the right carrier ID. */
  needsCarrier = new Map<string, number>();
  carrierOf = new Map<string, number>();
  /** Registered numbers the carrier hasn't reported on yet. */
  noInfo = new Set<string>();
  calls: { path: string; numbers: string[]; key: string | null; carriers: (number | undefined)[] }[] = [];
  fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const path = url.split("/").pop()!;
    const items = JSON.parse(String(init?.body)) as { number: string; carrier?: number; carrier_old?: number; carrier_new?: number }[];
    const numbers = items.map((n) => n.number);
    this.calls.push({ path, numbers, key: new Headers(init?.headers).get("17token"), carriers: items.map((i) => i.carrier ?? i.carrier_new) });
    const accepted: unknown[] = [];
    const rejected: unknown[] = [];
    for (const [i, n] of numbers.entries()) {
      if (path === "changecarrier") {
        this.carrierOf.set(n, items[i].carrier_new!);
        accepted.push({ number: n });
        continue;
      }
      if (path === "register") {
        const need = this.needsCarrier.get(n);
        if (need !== undefined && items[i].carrier !== need) rejected.push({ number: n, error: { code: -18019903, message: "Carrier can not be detected." } });
        else if (this.invalid.has(n)) rejected.push({ number: n, error: { code: -18019903, message: "Carrier can not be detected." } });
        else if (this.registered.has(n)) rejected.push({ number: n, error: { code: ALREADY_REGISTERED, message: "already registered" } });
        else {
          this.registered.add(n);
          if (items[i].carrier) this.carrierOf.set(n, items[i].carrier!);
          accepted.push({ number: n, carrier: this.carrierOf.get(n) ?? 100003 });
        }
      } else if (!this.registered.has(n)) rejected.push({ number: n, error: { code: -18019902, message: "not registered" } });
      else if (this.noInfo.has(n)) rejected.push({ number: n, error: { code: -18019909, message: "No tracking information at this time." } });
      else accepted.push({ number: n, carrier: this.carrierOf.get(n), track_info: this.info.get(n) ?? { latest_status: { status: "NotFound" } } });
    }
    return new Response(JSON.stringify({ code: 0, data: { accepted, rejected } }), { status: 200, headers: { "content-type": "application/json" } });
  };
}
const t17 = new Fake17();

function sync(env: Record<string, string | undefined> = { TRACK17_API_KEY: "key-1" }) {
  return runShipmentSync({ trigger: "test", fetchImpl: qbo.fetch, trackFetch: t17.fetch, sleep: async () => {}, now: () => qbo.now(), pageSize: 2, env });
}

function invoice(id: string, date: string, tracking?: string, shipVia = "FedEx") {
  qbo.invoices.set(id, {
    Id: id,
    DocNumber: `D${id}`,
    TxnDate: date,
    CustomerRef: { value: "c1", name: "Mercy Hospital" },
    TotalAmt: 100,
    Balance: 100,
    ShipDate: date,
    ShipMethodRef: { value: shipVia, name: shipVia },
    TrackingNum: tracking,
    CustomerMemo: { value: `PO# 45${id}0` },
  } as QboDoc);
}

const dropTestMappings = () => prisma.carrierMapping.deleteMany({ where: { match: { in: ["ward", "saia"] } } });

beforeAll(async () => {
  await prisma.$executeRaw(TABLES);
  await dropTestMappings();
  // The fake clock is 2026-11-19: the window starts 2026-09-20.
  invoice("1", "2026-11-10", "772899181234");
  invoice("2", "2026-11-12", "1Z999AA10123456784, 772899181234");
  invoice("3", "2026-11-12");
  invoice("4", "2026-08-01", "999999999999"); // too old
  invoice("5", "2026-11-15", "BADNUMBER123");
  t17.invalid.add("BADNUMBER123");
  t17.info.set("772899181234", {
    latest_status: { status: "InTransit" },
    latest_event: { time_utc: "2026-11-18T15:30:00Z", description: "Departed facility", location: "Memphis, TN" },
    time_metrics: { estimated_delivery_date: { from: "2026-11-21", to: "2026-11-21" } },
    tracking: { providers: [{ provider: { name: "FedEx" } }] },
  });
  t17.info.set("1Z999AA10123456784", { latest_status: { status: "Delivered" }, latest_event: { time_utc: "2026-11-17T18:00:00Z", description: "Delivered" } });
  await saveConnection(
    "admin@example.com",
    "9341458739894245",
    "sandbox",
    {
      accessToken: "access-1",
      refreshToken: "refresh-1",
      accessTokenExpiresAt: new Date(qbo.now().getTime() + 3600_000),
      refreshTokenExpiresAt: new Date(qbo.now().getTime() + 100 * 86_400_000),
    },
    "Fake Co",
  );
});

afterAll(async () => {
  await prisma.$executeRaw(TABLES);
  await dropTestMappings();
  await prisma.$disconnect();
});

describe("shipments sync", () => {
  it("lists tracking numbers without a 17TRACK key, and calls nothing", async () => {
    const r = await sync({});
    expect(r).toMatchObject({ status: "succeeded", shipments: 4 });
    expect(r.status === "succeeded" && r.note).toContain("17TRACK key not set");
    expect(t17.calls).toEqual([]);
    expect((await prisma.shipment.findMany({ orderBy: [{ invoiceQboId: "asc" }, { trackingNumber: "asc" }] })).map((s) => [s.invoiceQboId, s.trackingNumber])).toEqual([
      ["1", "772899181234"],
      ["2", "1Z999AA10123456784"],
      ["2", "772899181234"],
      ["5", "BADNUMBER123"],
    ]);
  });

  it("registers each number once, then stores status and estimated delivery", async () => {
    const r = await sync();
    expect(r).toMatchObject({ status: "succeeded", shipments: 4 });
    const reg = t17.calls.filter((c) => c.path === "register").flatMap((c) => c.numbers);
    expect(reg.sort()).toEqual(["1Z999AA10123456784", "772899181234", "BADNUMBER123"]);
    expect(t17.calls.every((c) => c.key === "key-1")).toBe(true);

    expect((await prisma.shipment.findFirstOrThrow({ where: { invoiceQboId: "1" } })).customerPo).toBe("4510");
    const fedex = await prisma.shipment.findMany({ where: { trackingNumber: "772899181234" } });
    expect(fedex).toHaveLength(2);
    for (const s of fedex) {
      expect([s.status, s.carrier, s.etaFrom?.toISOString().slice(0, 10), s.lastLocation]).toEqual(["InTransit", "FedEx", "2026-11-21", "Memphis, TN"]);
    }
    const bad = await prisma.shipment.findFirstOrThrow({ where: { trackingNumber: "BADNUMBER123" } });
    expect([bad.registered, bad.error]).toEqual([false, "Carrier can not be detected."]);

    const rows = await shipmentRows("2026-11-19");
    expect(rows.map((x) => [x.trackingNumber, x.state])).toEqual([
      ["BADNUMBER123", "pending"], // shipped Nov 15
      ["1Z999AA10123456784", "delivered"], // Nov 12
      ["772899181234", "transit"], // Nov 12
      ["772899181234", "transit"], // Nov 10
    ]);
    expect(rows.find((x) => x.trackingNumber === "BADNUMBER123")!.statusLabel).toBe("Not trackable");
  });

  it("doesn't re-register numbers or re-check delivered ones, and flags a missed estimate as late", async () => {
    t17.calls = [];
    qbo.tick(2 * 86_400_000);
    const r = await sync();
    expect(r.status).toBe("succeeded");
    // Only the refused number is offered again (a day has passed); delivered numbers aren't checked again.
    expect(t17.calls.filter((c) => c.path === "register").flatMap((c) => c.numbers)).toEqual(["BADNUMBER123"]);
    const checked = t17.calls.filter((c) => c.path === "gettrackinfo").flatMap((c) => c.numbers);
    expect(checked).toEqual(["772899181234"]);
    expect((await shipmentRows("2026-11-22")).find((x) => x.trackingNumber === "772899181234")!.state).toBe("late");
  });

  it("drops numbers removed from an invoice", async () => {
    invoice("2", "2026-11-12", "1Z999AA10123456784");
    await sync();
    expect((await prisma.shipment.findMany({ where: { invoiceQboId: "2" } })).map((s) => s.trackingNumber)).toEqual(["1Z999AA10123456784"]);
    expect(await prisma.shipment.count({ where: { invoiceQboId: "1" } })).toBe(1);
  });

  it("sends the carrier from Ship via for freight PRO numbers, and retries refused ones when a mapping is added", async () => {
    t17.needsCarrier.set("123456789", 100343);
    t17.needsCarrier.set("555000111", 777);
    invoice("6", "2026-11-20", "123456789", "AAA Cooper");
    invoice("7", "2026-11-20", "555000111", "Ward Trucking");
    t17.calls = [];
    await sync();
    const aaa = await prisma.shipment.findFirstOrThrow({ where: { trackingNumber: "123456789" } });
    expect([aaa.registered, aaa.carrierKey, aaa.error]).toEqual([true, 100343, null]);
    const reg = t17.calls.find((c) => c.path === "register")!;
    expect(reg.carriers[reg.numbers.indexOf("123456789")]).toBe(100343);
    const info = t17.calls.find((c) => c.path === "gettrackinfo")!;
    expect(info.carriers[info.numbers.indexOf("123456789")]).toBe(100343);
    expect((await prisma.shipment.findFirstOrThrow({ where: { trackingNumber: "555000111" } })).error).toBe("Carrier can not be detected.");

    // An admin adds Ward: the refused number is offered again at once, with the carrier.
    await prisma.carrierMapping.create({ data: { match: "ward", carrierKey: 777 } });
    await sync();
    const ward = await prisma.shipment.findFirstOrThrow({ where: { trackingNumber: "555000111" } });
    expect([ward.registered, ward.carrierKey, ward.error]).toEqual([true, 777, null]);
  });

  it("moves a number 17TRACK put under the wrong carrier", async () => {
    // 17TRACK auto-detected FedEx (100003) for this number before the mapping existed.
    invoice("8", "2026-11-20", "888777666", "Saia LTL");
    await sync();
    expect((await prisma.shipment.findFirstOrThrow({ where: { trackingNumber: "888777666" } })).carrierKey).toBe(100003);
    await prisma.carrierMapping.create({ data: { match: "saia", carrierKey: 4242 } });
    t17.calls = [];
    await sync();
    const moved = t17.calls.find((c) => c.path === "changecarrier")!;
    expect(moved.numbers).toEqual(["888777666"]);
    expect((await prisma.shipment.findFirstOrThrow({ where: { trackingNumber: "888777666" } })).carrierKey).toBe(4242);
  });

  it("keeps a number with no carrier information yet as waiting, not untrackable, and asks again", async () => {
    t17.noInfo.add("123450001");
    invoice("9", "2026-11-20", "123450001", "AAA Cooper");
    await sync();
    const s1 = await prisma.shipment.findFirstOrThrow({ where: { trackingNumber: "123450001" } });
    expect([s1.registered, s1.error, s1.subStatus]).toEqual([true, null, "No tracking information at this time."]);
    expect((await shipmentRows("2026-11-20")).find((r) => r.trackingNumber === "123450001")!.statusLabel).toBe("Waiting for carrier information");

    t17.noInfo.delete("123450001");
    t17.info.set("123450001", { latest_status: { status: "InTransit" }, time_metrics: { estimated_delivery_date: { from: "2026-11-24", to: "2026-11-24" } } });
    t17.calls = [];
    await sync();
    expect(t17.calls.filter((c) => c.path === "register")).toEqual([]);
    const s2 = await prisma.shipment.findFirstOrThrow({ where: { trackingNumber: "123450001" } });
    expect([s2.status, s2.etaFrom?.toISOString().slice(0, 10)]).toEqual(["InTransit", "2026-11-24"]);
  });
});
