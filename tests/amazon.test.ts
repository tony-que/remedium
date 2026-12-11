import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { financeLines, parseOrdersReport } from "@/lib/amazon/parse";
import { veeqoStores, amazonFeeTypes, amazonMonthly, amazonSkus, amazonStatus, amazonTotals, fbaOrders, rangeBounds, veeqoShipped } from "@/lib/amazon/queries";
import { runAmazonSync } from "@/lib/amazon/sync";
import { shipmentRows, type VeeqoOrder } from "@/lib/amazon/veeqo";
import type { FinancialEvents } from "@/lib/amazon/spapi";

// Amazon tab: Seller Central orders report and financial events, Veeqo shipments, against fakes.

const HEAD = [
  "amazon-order-id", "merchant-order-id", "purchase-date", "last-updated-date", "order-status", "fulfillment-channel", "sales-channel",
  "order-channel", "ship-service-level", "product-name", "sku", "asin", "item-status", "quantity", "currency", "item-price", "item-tax",
  "shipping-price", "shipping-tax", "gift-wrap-price", "gift-wrap-tax", "item-promotion-discount", "ship-promotion-discount",
  "ship-city", "ship-state", "ship-postal-code", "ship-country",
].join("\t");
function row(id: string, date: string, status: string, channel: "Amazon" | "Merchant", sku: string, qty: number, price: number, city = "Dallas", state = "TX") {
  return [id, "", date, date, status, channel, "Amazon.com", "", "Standard", `Product ${sku}`, sku, `B0${sku}`, status === "Cancelled" ? "Cancelled" : "Shipped", qty, "USD", price, (price * 0.08).toFixed(2), 0, 0, "", "", 0, 0, city, state, "75001", "US"].join("\t");
}
const REPORT = [
  HEAD,
  row("111-1", "2026-02-10T15:00:00+00:00", "Shipped", "Amazon", "REMSF99B-AMZ", 2, 40),
  row("111-1", "2026-02-10T15:00:00+00:00", "Shipped", "Amazon", "SCBW08-AMZ", 1, 15),
  row("111-2", "2026-03-02T18:00:00+00:00", "Shipped", "Merchant", "REMSF99B-AMZ", 1, 20, "Austin"),
  row("111-3", "2026-03-03T18:00:00+00:00", "Cancelled", "Merchant", "REMSF99B-AMZ", 5, 100),
].join("\n");

const charge = (ChargeType: string, CurrencyAmount: number) => ({ ChargeType, ChargeAmount: { CurrencyAmount, CurrencyCode: "USD" } });
const fee = (FeeType: string, CurrencyAmount: number) => ({ FeeType, FeeAmount: { CurrencyAmount, CurrencyCode: "USD" } });
const EVENTS_FEB: FinancialEvents = {
  ShipmentEventList: [
    {
      AmazonOrderId: "111-1",
      PostedDate: "2026-02-11T10:00:00Z",
      ShipmentItemList: [
        { SellerSKU: "REMSF99B-AMZ", QuantityShipped: 2, ItemChargeList: [charge("Principal", 40), charge("Tax", 3.2)], ItemFeeList: [fee("Commission", -6), fee("FBAPerUnitFulfillmentFee", -8)], ItemTaxWithheldList: [{ TaxesWithheld: [charge("MarketplaceFacilitatorTax-Principal", -3.2)] }] },
        { SellerSKU: "SCBW08-AMZ", QuantityShipped: 1, ItemChargeList: [charge("Principal", 15)], ItemFeeList: [fee("Commission", -2.25)] },
      ],
    },
  ],
};
const EVENTS_MAR: FinancialEvents = {
  ShipmentEventList: [
    { AmazonOrderId: "111-2", PostedDate: "2026-03-03T10:00:00Z", ShipmentItemList: [{ SellerSKU: "REMSF99B-AMZ", QuantityShipped: 1, ItemChargeList: [charge("Principal", 20), charge("ShippingCharge", 5)], ItemFeeList: [fee("Commission", -3)] }] },
  ],
  RefundEventList: [
    { AmazonOrderId: "111-1", PostedDate: "2026-03-04T10:00:00Z", ShipmentItemAdjustmentList: [{ SellerSKU: "SCBW08-AMZ", ItemChargeAdjustmentList: [charge("Principal", -15)], ItemFeeAdjustmentList: [fee("Commission", 1.8)] }] },
  ],
  ServiceFeeEventList: [{ FeeReason: "Subscription", FeeList: [fee("Subscription", -39.99)] }],
};

const VEEQO_ORDERS: VeeqoOrder[] = [
  {
    id: 501,
    number: "111-2",
    status: "shipped",
    channel: { name: "Amazon US" },
    customer: { full_name: "Pat Buyer" },
    deliver_to: { first_name: "Pat", last_name: "Buyer", company: "Buyer Clinic", address1: "12 Elm St", address2: "Suite 4", city: "Austin", state: "TX", zip_code: "78701", country: "US" },
    line_items: [{ quantity: 1, sellable: { sku_code: "REMSF99B-AMZ" } }],
    allocations: [{ shipment: { id: 9001, shipped_at: "2026-03-02T22:00:00Z", tracking_number: { tracking_number: "1Z999AA10123456784" }, carrier: { name: "UPS" }, service_name: "Ground" } }],
  },
  { id: 502, number: "W-77", status: "shipped", channel: { name: "Website" }, line_items: [{ quantity: 2, sellable: { sku_code: "SCBW08" } }], allocations: [{ shipment: { id: 9002, created_at: "2026-03-05T12:00:00Z", tracking_number: "9400111899223197428490", carrier: { name: "USPS" } } }] },
];

describe("parsing", () => {
  it("reads the all-orders report", () => {
    const rows = parseOrdersReport(REPORT);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ orderId: "111-1", sku: "REMSF99B-AMZ", quantity: 2, itemPrice: 40, fulfillment: "Amazon", shipCity: "Dallas" });
  });

  it("turns financial events into signed money lines; withheld tax cancels collected tax", () => {
    const lines = financeLines(EVENTS_FEB, new Date("2026-02-15T00:00:00Z"));
    const sum = (cat: string) => lines.filter((l) => l.category === cat).reduce((t, l) => t + l.amount, 0);
    expect(sum("sales")).toBe(55);
    expect(sum("fee")).toBeCloseTo(-16.25);
    expect(sum("tax")).toBeCloseTo(0);
    expect(lines.filter((l) => l.type === "Principal").map((l) => l.quantity)).toEqual([2, 1]);
  });

  it("reads Veeqo shipments, tracking as text or object", () => {
    expect(VEEQO_ORDERS.flatMap(shipmentRows).map((r) => [r.orderNumber, r.carrier, r.trackingNumber, r.units, r.shipTo])).toEqual([
      ["111-2", "UPS", "1Z999AA10123456784", 1, "Austin, TX"],
      ["W-77", "USPS", "9400111899223197428490", 2, null],
    ]);
    const [first] = VEEQO_ORDERS.flatMap(shipmentRows);
    expect([first.shipToName, first.shipToAddress]).toEqual(["Pat Buyer, Buyer Clinic", "12 Elm St, Suite 4, Austin, TX 78701"]);
    // Other spellings: shipping_address, address_line_1, postcode; the customer's name when the address has none.
    const [alt] = shipmentRows({ id: 9, customer: { full_name: "Lee Ray" }, shipping_address: { address_line_1: "5 Oak Ave", city: "Tulsa", region: "OK", postcode: "74103" } });
    expect([alt.shipToName, alt.shipToAddress, alt.shipTo]).toEqual(["Lee Ray", "5 Oak Ave, Tulsa, OK 74103", "Tulsa, OK"]);
  });

  it("works out date ranges", () => {
    expect(rangeBounds("30d", "2026-03-10")).toEqual({ from: "2026-02-09", to: "2026-03-11" });
    expect(rangeBounds("ytd", "2026-03-10")).toEqual({ from: "2026-01-01", to: "2026-03-11" });
    expect(rangeBounds("12m", "2026-03-10")).toEqual({ from: "2025-04-01", to: "2026-03-11" });
  });
});

// ---------------------------------------------------------------------------

let clock = new Date("2026-03-10T12:00:00Z");
const calls: string[] = [];
let reportPolls = 0;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  calls.push(`${init?.method ?? "GET"} ${url.host}${url.pathname}${url.search}`);
  if (url.host === "api.amazon.com") {
    const body = new URLSearchParams(String(init?.body));
    if (body.get("refresh_token") !== "rt-1") return json({ error: "invalid_grant" }, 400);
    return json({ access_token: "at-1", expires_in: 3600 });
  }
  if (url.host === "sellingpartnerapi-na.amazon.com") {
    if (new Headers(init?.headers).get("x-amz-access-token") !== "at-1") return json({ errors: [{ message: "Unauthorized" }] }, 403);
    if (url.pathname === "/reports/2021-06-30/reports" && init?.method === "POST") return json({ reportId: `r${calls.length}` });
    if (url.pathname.startsWith("/reports/2021-06-30/reports/")) {
      // Each report is "in progress" on the first look, then done.
      reportPolls++;
      return json({ reportId: "x", processingStatus: reportPolls % 2 ? "IN_PROGRESS" : "DONE", reportDocumentId: "doc-1" });
    }
    if (url.pathname === "/reports/2021-06-30/documents/doc-1") return json({ url: "https://files.example.com/doc-1", compressionAlgorithm: "GZIP" });
    if (url.pathname === "/finances/v0/financialEvents") {
      const token = url.searchParams.get("NextToken");
      if (token === "page2") return json({ payload: { FinancialEvents: { ServiceFeeEventList: EVENTS_MAR.ServiceFeeEventList } } });
      const after = new Date(url.searchParams.get("PostedAfter")!);
      const before = new Date(url.searchParams.get("PostedBefore")!);
      const inWindow = (d: string) => new Date(d) >= after && new Date(d) < before;
      const ev: FinancialEvents = {
        ShipmentEventList: [...EVENTS_FEB.ShipmentEventList!, ...EVENTS_MAR.ShipmentEventList!].filter((e) => inWindow(e.PostedDate!)),
        RefundEventList: EVENTS_MAR.RefundEventList!.filter((e) => inWindow(e.PostedDate!)),
      };
      // The window holding the refund has a second page (with the subscription fee).
      return json({ payload: { FinancialEvents: ev, ...(ev.RefundEventList!.length ? { NextToken: "page2" } : {}) } });
    }
  }
  if (url.host === "files.example.com") return new Response(gzipSync(Buffer.from(REPORT, "utf8")));
  if (url.host === "api.veeqo.com") {
    if (new Headers(init?.headers).get("x-api-key") !== "vk-1") return json({ error: "unauthorized" }, 401);
    return json(url.searchParams.get("page") === "1" ? VEEQO_ORDERS : []);
  }
  throw new Error(`unexpected request ${url}`);
};

const ENV = { SYNC_START_DATE: "2026-02-01", AMAZON_SP_CLIENT_ID: "cid", AMAZON_SP_CLIENT_SECRET: "secret", AMAZON_SP_REFRESH_TOKEN: "rt-1", VEEQO_API_KEY: "vk-1" };
const TABLES = "TRUNCATE amazon_order_lines, amazon_finance_lines, veeqo_shipments, amazon_sync_state, amazon_sync_runs RESTART IDENTITY";
const run = (env: Record<string, string | undefined> = ENV) => runAmazonSync({ trigger: "test", fetchImpl: fakeFetch, sleep: async () => {}, now: () => clock, env, pollMs: 1 });

beforeAll(async () => {
  await prisma.$executeRawUnsafe(TABLES);
});
afterAll(async () => {
  await prisma.$executeRawUnsafe(TABLES);
  await prisma.$disconnect();
});

describe("amazon sync", () => {
  it("does nothing without credentials, and says so", async () => {
    const r = await run({ SYNC_START_DATE: "2026-02-01" });
    expect(r).toMatchObject({ status: "succeeded", note: "Veeqo: key not set; Amazon: credentials not set" });
    expect(calls).toEqual([]);
  });

  it("reads Veeqo, orders reports window by window, and finances", async () => {
    const r = await run();
    expect(r.status).toBe("succeeded");
    expect(r.status === "succeeded" && r.note).toContain("Veeqo: 2 shipped orders read (2 shipments); 1 with a ship-to address; ship-to fields sent: address1, address2, city, company, country, first_name, last_name, state, zip_code");
    // Feb 1 → Mar 3 and Mar 3 → now: two reports, each read after one "in progress".
    expect(calls.filter((c) => c.startsWith("POST sellingpartnerapi-na.amazon.com/reports"))).toHaveLength(2);
    expect(await prisma.amazonOrderLine.count()).toBe(4);
    const state = await prisma.amazonSyncState.findMany({ orderBy: { stream: "asc" } });
    expect(state.map((s) => [s.stream, s.pendingReportId])).toEqual([["finances", null], ["orders", null], ["veeqo", null]]);

    const t = await amazonTotals("2026-02-01", "2026-03-11");
    // Orders: 111-1 (3 units, $55) and 111-2 (1 unit, $20); 111-3 cancelled.
    expect([t.orders, t.units, t.revenue, t.fbaUnits]).toEqual([2, 4, 75, 3]);
    // Money: sales 40+15+20+5 = 80; refund −15; fees −16.25 −3 +1.8 −39.99 = −57.44; tax nets to 0.
    expect([t.grossSales, t.refunds, Number(t.fees.toFixed(2)), Number(t.net.toFixed(2))]).toEqual([80, -15, -57.44, 7.56]);

    const skus = await amazonSkus("2026-02-01", "2026-03-11");
    expect(skus.map((s) => [s.sku, s.units, s.revenue, s.refunds])).toEqual([
      ["REMSF99B-AMZ", 3, 60, 0],
      ["SCBW08-AMZ", 1, 15, -15],
    ]);
    expect((await amazonFeeTypes("2026-02-01", "2026-03-11")).map((f) => f.type)).toEqual(["Subscription", "Commission", "FBAPerUnitFulfillmentFee"]);
    const shipped = await veeqoShipped("2026-02-01", "2026-03-11");
    expect(shipped.rows.map((s) => s.trackingNumber)).toEqual(["9400111899223197428490", "1Z999AA10123456784"]);
    expect(await veeqoStores("2026-02-01", "2026-03-11")).toEqual([
      { store: "Amazon US", shipments: 1 },
      { store: "Website", shipments: 1 },
    ]);
    expect((await veeqoShipped("2026-02-01", "2026-03-11", "Amazon US")).rows.map((s) => s.orderNumber)).toEqual(["111-2"]);
    expect((await fbaOrders("2026-02-01", "2026-03-11")).rows.map((o) => [o.orderId, o.units])).toEqual([["111-1", 3]]);
    const months = await amazonMonthly("2026-02-01", "2026-03-11");
    expect(months.map((m) => [m.month, m.revenue, m.units])).toEqual([
      ["2026-02-01", 55, 3],
      ["2026-03-01", 20, 1],
    ]);
    expect(Number(months.reduce((t, m) => t + m.net, 0).toFixed(2))).toBe(7.56);
    expect((await amazonStatus()).orders).not.toBeNull();
  });

  it("is idempotent: a later run re-reads recent windows without doubling anything", async () => {
    clock = new Date("2026-03-10T14:00:00Z");
    const r = await run();
    expect(r.status).toBe("succeeded");
    expect(await prisma.amazonOrderLine.count()).toBe(4);
    expect(await prisma.veeqoShipment.count()).toBe(2);
    const t = await amazonTotals("2026-02-01", "2026-03-11");
    expect(Number(t.net.toFixed(2))).toBe(7.56);
  });

  it("reports a bad Amazon sign-in without stopping Veeqo", async () => {
    const r = await run({ ...ENV, AMAZON_SP_REFRESH_TOKEN: "wrong" });
    expect(r.status).toBe("failed");
    expect(r.status === "failed" && r.error).toContain("Amazon sign-in failed");
    expect(r.status === "failed" && r.note).toContain("Veeqo:");
  });
});
