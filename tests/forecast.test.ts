import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/db";
import { buildForecast, customerForecast, forecastMonths, historyMonths, skuForecast } from "@/lib/forecast/forecast";

const TODAY = "2026-12-04"; // history: Jun–Nov 2026
const TABLES = Prisma.sql`TRUNCATE invoice_lines, invoices, items, customers RESTART IDENTITY CASCADE`;
let n = 0;

async function sale(docType: "invoice" | "credit_memo", date: string, item: string, qty: number, amount: number, customer = "c1") {
  const id = `${docType}-${++n}`;
  await prisma.invoice.create({
    data: {
      docType,
      qboId: id,
      docNumber: id,
      txnDate: new Date(`${date}T00:00:00Z`),
      customerQboId: customer,
      totalAmt: new Prisma.Decimal(amount),
      balance: new Prisma.Decimal(0),
      lastUpdatedQbo: new Date(),
      lines: { create: [{ lineNum: 1, itemQboId: item, qty: new Prisma.Decimal(qty), unitPrice: new Prisma.Decimal(qty ? amount / qty : 0), amount: new Prisma.Decimal(amount) }] },
    },
  });
}

beforeAll(async () => {
  await prisma.$executeRaw(TABLES);
  await prisma.customer.createMany({
    data: [
      { qboId: "c1", displayName: "Lakeland Supply Chain", active: true },
      { qboId: "c2", displayName: "Nashville Supply Chain", active: true },
    ],
  });
  await prisma.item.createMany({
    data: [
      { qboId: "i1", fullName: "Wound Care:REMSF99B", sku: "REMSF99B", baseSku: "REMSF99B", isProduct: true },
      { qboId: "i2", fullName: "Wound Care:REMSF99B-AMZ", sku: "REMSF99B-AMZ", baseSku: "REMSF99B", isProduct: true },
      { qboId: "i3", fullName: "Skin Care:SCAF1003", sku: "SCAF1003", baseSku: "SCAF1003", isProduct: true },
      { qboId: "i4", fullName: "Freight:Shipping", sku: "Shipping", baseSku: "Shipping", isProduct: false },
    ],
  });
  // REMSF99B: 600 cases / $36,000 over Jun–Nov, with an Amazon sale and a credit memo.
  await sale("invoice", "2026-06-10", "i1", 300, 18000);
  await sale("invoice", "2026-08-31", "i1", 200, 12000);
  await sale("invoice", "2026-10-05", "i2", 120, 7200);
  await sale("credit_memo", "2026-11-02", "i1", 20, 1200);
  // Outside the window: May and this month.
  await sale("invoice", "2026-05-31", "i1", 999, 99999);
  await sale("invoice", "2026-12-01", "i1", 999, 99999);
  // SCAF1003: 6 cases in July only, to a second customer.
  await sale("invoice", "2026-07-15", "i3", 6, 300, "c2");
  // Not a product.
  await sale("invoice", "2026-07-15", "i4", 1, 50);
});

afterAll(async () => {
  await prisma.$executeRaw(TABLES);
  await prisma.$disconnect();
});

describe("forecast months", () => {
  it("uses the last 6 full months and forecasts from this month", () => {
    expect(historyMonths(TODAY)).toEqual(["2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"]);
    expect(historyMonths("2026-02-15")).toEqual(["2025-08-01", "2025-09-01", "2025-10-01", "2025-11-01", "2025-12-01", "2026-01-01"]);
    expect(forecastMonths(TODAY, 3)).toEqual(["2026-12-01", "2027-01-01", "2027-02-01"]);
  });
});

describe("buildForecast", () => {
  it("averages over all 6 months, counting months without sales as zero", () => {
    const months = historyMonths(TODAY);
    const [r] = buildForecast([{ sku: "X", month: "2026-07-01", line: "support", description: null, cases: 12, dollars: 600, packs: false }], months);
    expect(r.history.map((h) => h.cases)).toEqual([0, 12, 0, 0, 0, 0]);
    expect([r.casesPerMonth, r.dollarsPerMonth, r.avgPrice]).toEqual([2, 100, 50]);
  });
});

describe("skuForecast", () => {
  it("rolls Amazon variants into the base SKU, nets credit memos and leaves out non-products", async () => {
    const { months, rows } = await skuForecast(TODAY);
    expect(months[0]).toBe("2026-06-01");
    expect(rows.map((r) => r.sku)).toEqual(["REMSF99B", "SCAF1003"]);
    const foam = rows[0];
    expect(foam.line).toBe("wound");
    expect(foam.history.map((h) => h.cases)).toEqual([300, 0, 200, 0, 120, -20]);
    expect(foam.casesPerMonth).toBeCloseTo(600 / 6, 6);
    expect(foam.dollarsPerMonth).toBeCloseTo(36000 / 6, 6);
    expect(rows[1]).toMatchObject({ line: "skin", casesPerMonth: 1, dollarsPerMonth: 50 });
  });
});

describe("customerForecast", () => {
  it("forecasts each customer's products, and one customer's SKUs", async () => {
    const { rows } = await customerForecast(TODAY);
    expect(rows.map((r) => [r.sku, r.description, r.casesPerMonth, r.dollarsPerMonth])).toEqual([
      ["c1", "Lakeland Supply Chain", 100, 6000],
      ["c2", "Nashville Supply Chain", 1, 50],
    ]);
    const skin = await customerForecast(TODAY, "skin");
    expect(skin.rows.map((r) => r.sku)).toEqual(["c2"]);
    const c2 = await skuForecast(TODAY, "c2");
    expect(c2.rows.map((r) => r.sku)).toEqual(["SCAF1003"]);
  });
});
