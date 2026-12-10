import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  annualize,
  hcaImplementation,
  linkCustomer,
  linkFromMapping,
  locationWords,
  replaceHcaUsage,
  statusOf,
  suggestCustomers,
  totalOf,
  type HcaCell,
} from "@/lib/hca/implementation";
import { parseHcaUsageCsv } from "@/lib/hca/usage-file";
import { parseHcaMappingCsv } from "@/lib/hca/mapping-file";

const TODAY = "2026-12-07";
const TABLES = Prisma.sql`TRUNCATE hca_usage, hca_location_customers, invoice_lines, invoices, items, customers, sku_conversions, audit_log RESTART IDENTITY CASCADE`;

describe("HCA files", () => {
  it("reads HCA's usage file with its own column names, adding nothing up", () => {
    const rows = parseHcaUsageCsv(
      [
        "Normalized Division,Warehouse Name,Mfg Vendor Catalog Num,Mfg Vendor Name,Long Item Desc,SIN,Remedium Mfg Cat #,Cross Mfg Name,Cross Itm Desc,Cross SIN,Est ANNUALIZED Purchase Qty (eaches)",
        'CAPITAL DIVISION,NASHVILLE SUPPLY CHAIN,595300,MOLNLYCKE,"DRESSING 4X4IN",2467281,remsf44b,REMEDIUM,NUVERIA 4X4,9206406,"2,206"',
        "ASD West,KANSAS  CITY SUPPLY CHAIN,294399,MOLNLYCKE,DRESSING 6X6,2239351,REMNSF66,REMEDIUM,NUVERIA 6X6,9206419,14.53488372",
      ].join("\n"),
    );
    expect(rows).toEqual([
      { division: "CAPITAL DIVISION", location: "NASHVILLE SUPPLY CHAIN", sku: "REMSF44B", competitorVendor: "MOLNLYCKE", competitorItem: "DRESSING 4X4IN", annualEaches: 2206 },
      { division: "ASD West", location: "KANSAS CITY SUPPLY CHAIN", sku: "REMNSF66", competitorVendor: "MOLNLYCKE", competitorItem: "DRESSING 6X6", annualEaches: 14.53 },
    ]);
    expect(() => parseHcaUsageCsv("Warehouse Name,qty\nX,1")).toThrow(/Remedium Mfg Cat #/);
  });

  it("reads the location mapping file", () => {
    expect(parseHcaMappingCsv("Customer,Central Warehouse\nHCA Florida Brandon Hospital,lakeland supplychain rdc\n")).toEqual([
      { customer: "HCA Florida Brandon Hospital", location: "LAKELAND SUPPLYCHAIN RDC" },
    ]);
    expect(() => parseHcaMappingCsv("name,thing\na,b")).toThrow(/customer column/);
  });
});

describe("rules", () => {
  it("totals a row or column: each cell capped at its usage, unlinked locations left out", () => {
    const cell = (expected: number, annualized: number, status: HcaCell["status"] = "partial"): HcaCell => ({
      location: "L", sku: "S", divisions: [], expected, goLive: "2026-01-01", eachesSinceGoLive: 0, annualized, pct: annualized / expected, status, missingConversion: false,
    });
    // 150 of 100 counts as 100; 20 of 100 as 20; the unlinked 1000 not at all → 120 / 200.
    const t = totalOf([cell(100, 150, "implemented"), cell(100, 20), cell(1000, 0, "not_linked")]);
    expect([t.expected, t.captured, t.pct, t.status]).toEqual([200, 120, 0.6, "partial"]);
    expect(totalOf([cell(100, 0, "not_linked")]).status).toBe("not_linked");
    expect(totalOf([cell(100, 90, "implemented")]).status).toBe("implemented");
  });

  it("annualizes from go-live, counting at least 90 days", () => {
    expect(annualize(500, "2026-06-10", TODAY)).toBeCloseTo((500 * 365) / 181, 6);
    expect(annualize(500, "2026-12-01", TODAY)).toBeCloseTo((500 * 365) / 90, 6);
    expect(annualize(0, null, TODAY)).toBe(0);
  });

  it("sorts into implemented, partial and not started", () => {
    expect([statusOf(0.8, true), statusOf(0.79, true), statusOf(0.2, true), statusOf(0.19, true), statusOf(null, true), statusOf(2, false)]).toEqual([
      "implemented",
      "partial",
      "partial",
      "not_started",
      "not_started",
      "not_linked",
    ]);
  });

  it("suggests customers by the location's city", () => {
    expect(locationWords("LAKELAND SUPPLYCHAIN RDC")).toEqual(["LAKELAND"]);
    expect(locationWords("S CALIFORNIA SUPPLY CH")).toEqual(["CALIFORNIA"]);
    const cs = [{ name: "Lakeland Regional" }, { name: "HCA Lakeland Supply Chain" }, { name: "Tampa General" }];
    expect(suggestCustomers("LAKELAND SUPPLYCHAIN RDC", cs).map((c) => c.name)).toEqual(["HCA Lakeland Supply Chain", "Lakeland Regional"]);
  });
});

async function invoice(id: string, customer: string, date: string, item: string, qty: number, docType: "invoice" | "credit_memo" = "invoice") {
  await prisma.invoice.create({
    data: {
      docType,
      qboId: id,
      docNumber: id,
      txnDate: new Date(`${date}T00:00:00Z`),
      customerQboId: customer,
      totalAmt: new Prisma.Decimal(qty),
      balance: new Prisma.Decimal(0),
      lastUpdatedQbo: new Date(),
      lines: { create: [{ lineNum: 1, itemQboId: item, qty: new Prisma.Decimal(qty), unitPrice: new Prisma.Decimal(1), amount: new Prisma.Decimal(qty) }] },
    },
  });
}

describe("HCA implementation", () => {
  beforeAll(async () => {
    await prisma.$executeRaw(TABLES);
    await replaceHcaUsage("test", [
      { division: "TRISTAR DIVISION", location: "NASHVILLE SUPPLY CHAIN", sku: "REMSF44B", competitorVendor: null, competitorItem: null, annualEaches: 1000 },
      { division: "CAPITAL DIVISION", location: "NASHVILLE SUPPLY CHAIN", sku: "REMSF44B", competitorVendor: null, competitorItem: null, annualEaches: 1000 },
      { division: "CAPITAL DIVISION", location: "NASHVILLE SUPPLY CHAIN", sku: "REMSF99B", competitorVendor: null, competitorItem: null, annualEaches: 400 },
      { division: "CAPITAL DIVISION", location: "NASHVILLE SUPPLY CHAIN", sku: "REMSF66B", competitorVendor: null, competitorItem: null, annualEaches: 300 },
      { division: "WEST FLORIDA DIVISION", location: "LAKELAND SUPPLYCHAIN RDC", sku: "REMSF44B", competitorVendor: null, competitorItem: null, annualEaches: 500 },
    ]);
    await prisma.customer.createMany({
      data: [
        { qboId: "c1", displayName: "HCA TriStar Centennial", active: true },
        { qboId: "c2", displayName: "HCA Nashville Supply Chain", active: true },
        { qboId: "c3", displayName: "Someone Else", active: true },
      ],
    });
    await prisma.item.createMany({
      data: [
        { qboId: "i44", fullName: "Wound Care:REMSF44B", sku: "REMSF44B", baseSku: "REMSF44B", isProduct: true },
        { qboId: "i99", fullName: "Wound Care:REMSF99B", sku: "REMSF99B", baseSku: "REMSF99B", isProduct: true },
      ],
    });
    await prisma.skuConversion.createMany({ data: [{ sku: "REMSF44B", eachesPerUnit: 100, updatedBy: "test" }] });
    // Nashville, REMSF44B: two customers, 20 cases (2,000 eaches) since Jun 10, less a 2-case credit.
    await invoice("a", "c1", "2026-06-10", "i44", 10);
    await invoice("b", "c2", "2026-09-01", "i44", 10);
    await invoice("cm", "c2", "2026-10-01", "i44", 2, "credit_memo");
    // REMSF99B has no eaches conversion.
    await invoice("d", "c2", "2026-11-01", "i99", 3);
    // Not an HCA customer.
    await invoice("e", "c3", "2026-06-01", "i44", 99);
    await linkFromMapping("test", parseHcaMappingCsv("customer,warehouse\nHCA TriStar Centennial,NASHVILLE SUPPLY CHAIN\nhca nashville  supply chain,NASHVILLE SUPPLY CHAIN\n"));
  });

  afterAll(async () => {
    await prisma.$executeRaw(TABLES);
    await prisma.$disconnect();
  });

  it("compares annualized purchases since go-live with HCA's usage", async () => {
    const { cells, locations, skus } = await hcaImplementation(TODAY);
    expect(skus).toEqual(["REMSF44B", "REMSF99B", "REMSF66B"]);
    expect(locations.map((l) => [l.name, l.customers.map((c) => c.name)])).toEqual([
      ["NASHVILLE SUPPLY CHAIN", ["HCA Nashville Supply Chain", "HCA TriStar Centennial"]],
      ["LAKELAND SUPPLYCHAIN RDC", []],
    ]);
    const get = (l: string, s: string) => cells.find((c) => c.location === l && c.sku === s)!;
    const n44 = get("NASHVILLE SUPPLY CHAIN", "REMSF44B");
    expect(n44).toMatchObject({ expected: 2000, goLive: "2026-06-10", eachesSinceGoLive: 1800, status: "implemented", missingConversion: false });
    expect(n44.divisions).toEqual(["CAPITAL DIVISION", "TRISTAR DIVISION"]);
    expect(n44.annualized).toBeCloseTo((1800 * 365) / 181, 6);
    expect(get("NASHVILLE SUPPLY CHAIN", "REMSF99B")).toMatchObject({ eachesSinceGoLive: 0, missingConversion: true, status: "not_started" });
    expect(get("NASHVILLE SUPPLY CHAIN", "REMSF66B")).toMatchObject({ goLive: null, status: "not_started" });
    expect(get("LAKELAND SUPPLYCHAIN RDC", "REMSF44B")).toMatchObject({ status: "not_linked" });
  });

  it("links from a mapping file and reports what didn't match", async () => {
    const r = await linkFromMapping("test", [
      { customer: "Someone Else", location: "LAKELAND SUPPLYCHAIN RDC" },
      { customer: "Nobody", location: "LAKELAND SUPPLYCHAIN RDC" },
      { customer: "HCA TriStar Centennial", location: "ATLANTIS SUPPLY CHAIN" },
    ]);
    expect(r).toEqual({ linked: 1, unknownCustomers: ["Nobody"], unknownLocations: ["ATLANTIS SUPPLY CHAIN"], ambiguous: [] });
    await expect(linkCustomer("test", "NASHVILLE SUPPLY CHAIN", "c3")).rejects.toThrow(/already linked to LAKELAND/);
    // Moving a customer: the file wins.
    await linkFromMapping("test", [{ customer: "Someone Else", location: "NASHVILLE SUPPLY CHAIN" }]);
    expect((await prisma.hcaLocationCustomer.findUniqueOrThrow({ where: { customerQboId: "c3" } })).location).toBe("NASHVILLE SUPPLY CHAIN");
  });
});
