import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { saveConnection } from "@/lib/qbo/connection";
import { runSync } from "@/lib/sync/run";
import { billLines, type QboPurchaseDoc } from "@/lib/purchasing/sync";
import { customerName, customerTable, skuTable, totals } from "@/lib/metrics/queries";
import { headline } from "@/lib/metrics/dashboard";
import type { Filters } from "@/lib/metrics/filters";
import type { QboBill } from "@/lib/inventory/purchase-orders";
import { FakeQbo } from "./helpers/fake-qbo";

// Purchasing: bills less vendor credits, SKU lines only, through the same queries as Sales.

const qbo = new FakeQbo();

async function reset() {
  await prisma.$executeRaw`TRUNCATE bill_lines, payment_links, payments, invoice_lines, invoices, items, customers, sync_runs, qbo_connection, audit_log RESTART IDENTITY CASCADE`;
}

type Line = [item: string, qty: number, amount: number] | ["account", number];
function purchase(id: string, date: string, vendor: [string, string], lines: Line[], docNumber = `B${id}`): QboPurchaseDoc {
  return {
    Id: id,
    DocNumber: docNumber,
    TxnDate: date,
    VendorRef: { value: vendor[0], name: vendor[1] },
    Line: lines.map((l, i) =>
      l[0] === "account"
        ? { Id: String(i + 1), DetailType: "AccountBasedExpenseLineDetail", Amount: l[1], AccountBasedExpenseLineDetail: { AccountRef: { value: "80", name: "Freight In" } } }
        : { Id: String(i + 1), DetailType: "ItemBasedExpenseLineDetail", Amount: l[2], Description: `line ${i + 1}`, ItemBasedExpenseLineDetail: { ItemRef: { value: l[0], name: `X:${l[0]}` }, Qty: l[1], UnitPrice: (l[2] as number) / l[1] } },
    ),
  };
}

const ACME: [string, string] = ["v1", "Acme Medical Mfg"];
const BETA: [string, string] = ["v2", "Beta Packaging"];
const f = (patch: Partial<Filters> = {}): Filters => ({
  from: "2026-01-01",
  to: "2026-12-31",
  measure: "sales",
  customer: null,
  sku: null,
  excludeZero: false,
  amazonSeparate: false,
  interval: "month",
  line: null,
  source: "purchases",
  ...patch,
});

describe("billLines", () => {
  it("keeps item lines only, with quantity, cost and amount", () => {
    const rows = billLines("bill", purchase("1", "2026-03-01", ACME, [["1", 10, 500], ["account", 75]]));
    expect(rows.map((r) => [r.itemQboId, r.qty, r.unitPrice, r.amount, r.vendorName])).toEqual([["1", "10.00", "50.0000", "500.00", "Acme Medical Mfg"]]);
  });

  it("works out a missing quantity from amount ÷ unit price", () => {
    const d = purchase("2", "2026-03-01", ACME, [["1", 4, 200]]);
    delete d.Line![0].ItemBasedExpenseLineDetail!.Qty;
    expect(billLines("bill", d)[0].qty).toBe("4.00");
  });
});

beforeAll(async () => {
  await reset();
  qbo.items.set("1", { Id: "1", Name: "REMSF99B", FullyQualifiedName: "Wound Care:REMSF99B", Type: "Inventory", Active: true });
  qbo.items.set("3", { Id: "3", Name: "SCBW08", FullyQualifiedName: "Skin:SCBW08", Type: "Inventory", Active: true });
  qbo.items.set("9", { Id: "9", Name: "Shipping", FullyQualifiedName: "Freight:Shipping", Type: "Service", Active: true });
  qbo.bills.set("10", purchase("10", "2026-02-01", ACME, [["1", 10, 1000], ["9", 1, 90], ["account", 60]]) as QboBill);
  qbo.bills.set("11", purchase("11", "2026-03-05", ACME, [["3", 5, 250]]) as QboBill);
  qbo.bills.set("12", purchase("12", "2026-03-10", BETA, [["1", 2, 210]]) as QboBill);
  qbo.bills.set("13", purchase("13", "2025-03-10", BETA, [["1", 1, 100]]) as QboBill); // last year
  qbo.vendorCredits.set("20", purchase("20", "2026-03-15", ACME, [["1", 1, 100]], "VC20") as QboBill);
  qbo.tick(2 * 3600_000);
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
  const r = await runSync({ trigger: "cron", fetchImpl: qbo.fetch, sleep: async () => {}, now: () => qbo.now(), startDate: "2024-01-01", pageSize: 2 });
  expect(r.status).toBe("succeeded");
});

afterAll(async () => {
  await reset();
  await prisma.$disconnect();
});

describe("purchasing sync and queries", () => {
  it("stores bill and vendor credit item lines, and counts only product SKUs, credits negative", async () => {
    expect(await prisma.billLine.count()).toBe(6); // item lines: bill 10 (two), 11, 12, 13 and credit 20; the account line isn't stored
    const t = await totals(f());
    // 1000 + 250 + 210 − 100 (vendor credit); shipping (non-product) and the account line left out.
    expect(t).toMatchObject({ sales: 1360, units: 16, invoices: 3, customers: 2 });
  });

  it("splits by vendor and by SKU", async () => {
    const vendors = (await customerTable(f())).sort((a, b) => b.sales - a.sales);
    expect(vendors.map((v) => [v.customer, v.sales, v.invoices, v.skusBought])).toEqual([
      ["Acme Medical Mfg", 1150, 2, 2],
      ["Beta Packaging", 210, 1, 1],
    ]);
    const skus = (await skuTable(f())).rows.sort((a, b) => b.sales - a.sales);
    expect(skus.map((s) => [s.sku, s.sales, s.units, s.avgPrice])).toEqual([
      ["REMSF99B", 1110, 11, 1110 / 11],
      ["SCBW08", 250, 5, 50],
    ]);
    // A vendor filter narrows the SKU view.
    expect((await skuTable(f({ customer: "v2" }))).rows.map((s) => s.sku)).toEqual(["REMSF99B"]);
    expect(await customerName("v2", "purchases")).toBe("Beta Packaging");
  });

  it("re-reads in full: a deleted bill drops out, an edited one changes", async () => {
    qbo.bills.delete("12");
    qbo.bills.set("11", purchase("11", "2026-03-05", ACME, [["3", 6, 300]]) as QboBill);
    qbo.tick(3600_000);
    const r = await runSync({ trigger: "cron", fetchImpl: qbo.fetch, sleep: async () => {}, now: () => qbo.now(), startDate: "2024-01-01", pageSize: 2 });
    expect(r.status).toBe("succeeded");
    expect((await totals(f())).sales).toBe(1000 + 300 - 100);
  });

  it("writes the headline in purchasing words", () => {
    const h = headline(
      f(),
      [{ sku: "REMSF99B", category: null, description: null, units: 1, eaches: 0, sales: 10, eachesPerUnit: null, mixedConversion: false, missingConversion: true, mixesPacks: false, avgPrice: 10, pctOfSales: 100 }],
      [{ customerId: "v1", customer: "Acme Medical Mfg", units: 1, eaches: 0, sales: 10, invoices: 1, skusBought: 1, pctOfSales: 100 }],
      null,
    );
    expect(h).toBe("REMSF99B leads with 100.0% of spend; Acme Medical Mfg is the largest vendor at 100.0%.");
  });
});
