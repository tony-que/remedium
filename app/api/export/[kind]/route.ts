import { NextResponse, type NextRequest } from "next/server";
import { apiGate } from "@/lib/access";
import { csvCell, decimalCell, toCsv } from "@/lib/csv";
import { parseFilters, todayCentral } from "@/lib/metrics/filters";
import { byPeriod, customerTable, flatLines, grid, skuTable } from "@/lib/metrics/queries";
import { customerForecast, FORECAST_MONTHS, forecastMonths, skuForecast } from "@/lib/forecast/forecast";

export const dynamic = "force-dynamic";

const r2 = (n: number) => Math.round(n * 100) / 100;
const r1 = (n: number) => Math.round(n * 10) / 10;

/** CSV of one dashboard table, or of the flat line data, for the filters in the query string. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ kind: string }> }) {
  const gate = await apiGate("viewer");
  if (gate instanceof NextResponse) return gate;
  const { kind } = await params;
  const buying = req.nextUrl.searchParams.get("source") === "purchases";
  const f = { ...parseFilters(req.nextUrl.searchParams, todayCentral()), source: buying ? ("purchases" as const) : ("sales" as const) };
  // Column names: the Purchasing tab's exports say vendor / spend / bills.
  const party = buying ? "vendor" : "customer";
  const dollars = buying ? "spend" : "sales";
  let header: string[];
  let rows: string[][];
  let name = `remedium-${buying ? "purchasing-" : ""}${kind}-${f.from}-to-${f.to}.csv`;

  switch (kind) {
    case "lines": {
      header = ["date", "type", "doc_number", party, "sku", "base_sku", "category", "is_product", "description", "qty", "unit_price", "amount", "eaches_per_unit", "eaches"];
      rows = (await flatLines(f)).map((l) => [
        csvCell(l.txnDate), csvCell(l.docType), csvCell(l.docNumber), csvCell(l.customer), csvCell(l.sku), csvCell(l.baseSku),
        csvCell(l.category), csvCell(l.isProduct), csvCell(l.description), decimalCell(l.qty), decimalCell(l.unitPrice),
        decimalCell(l.amount), csvCell(l.eachesPerUnit), decimalCell(l.eaches),
      ]);
      break;
    }
    case "skus": {
      header = ["sku", "category", "description", "cases", "eaches_per_case", "eaches", dollars, buying ? "avg_cost" : "avg_price", buying ? "pct_of_spend" : "pct_of_product_sales", "mixes_cases_and_packs"];
      rows = (await skuTable(f)).rows
        .sort((a, b) => b.sales - a.sales)
        .map((r) => [
          csvCell(r.sku), csvCell(r.category), csvCell(r.description), csvCell(r2(r.units)),
          csvCell(r.missingConversion ? "none" : r.mixedConversion ? "mixed" : r.eachesPerUnit), csvCell(r2(r.eaches)),
          csvCell(r2(r.sales)), csvCell(r.avgPrice === null ? null : r2(r.avgPrice)), csvCell(r1(r.pctOfSales)), csvCell(r.mixesPacks),
        ]);
      break;
    }
    case "customers": {
      header = [party, "cases", "eaches", dollars, buying ? "bills" : "invoices", buying ? "skus_supplied" : "skus_bought", `pct_of_${dollars}`];
      rows = (await customerTable(f))
        .sort((a, b) => b.sales - a.sales)
        .map((r) => [csvCell(r.customer), csvCell(r2(r.units)), csvCell(r2(r.eaches)), csvCell(r2(r.sales)), csvCell(r.invoices), csvCell(r.skusBought), csvCell(r1(r.pctOfSales))]);
      break;
    }
    case "grid": {
      const g = await grid(f);
      header = [party, ...g.skus];
      rows = g.rows.map((r) => [csvCell(r.customer), ...g.skus.map((s) => csvCell(r2(r.cells[s] ?? 0)))]);
      break;
    }
    case "months":
    case "weeks": {
      const weekly = kind === "weeks";
      header = [weekly ? "week_starting" : "month", dollars, "cases", "eaches"];
      rows = (await byPeriod(f, weekly ? "week" : "month")).map((r) => [csvCell(weekly ? r.period : r.period.slice(0, 7)), csvCell(r2(r.sales)), csvCell(r2(r.units)), csvCell(r2(r.eaches))]);
      break;
    }
    case "forecast": {
      // ?view=customer: by customer; ?customer=<id>: that customer's SKUs; otherwise by SKU.
      const today = todayCentral();
      const sp = req.nextUrl.searchParams;
      const customerId = sp.get("customer") || null;
      const byCustomer = sp.get("view") === "customer" && !customerId;
      const { months, rows: fr } = byCustomer ? await customerForecast(today, f.line) : await skuForecast(today, customerId);
      const ahead = forecastMonths(today, FORECAST_MONTHS);
      const ym = (m: string) => m.slice(0, 7);
      header = [
        ...(byCustomer ? ["customer_id", "customer"] : ["sku", "product_line", "description"]),
        ...months.flatMap((m) => [`${ym(m)}_cases`, `${ym(m)}_sales`]),
        "forecast_cases_per_month", "forecast_sales_per_month",
        ...ahead.flatMap((m) => [`forecast_${ym(m)}_cases`, `forecast_${ym(m)}_sales`]),
        ...(byCustomer ? [] : ["mixes_cases_and_packs"]),
      ];
      rows = fr
        .filter((r) => (byCustomer || !f.line || r.line === f.line) && (r.casesPerMonth !== 0 || r.dollarsPerMonth !== 0))
        .map((r) => [
          ...(byCustomer ? [csvCell(r.sku), csvCell(r.description)] : [csvCell(r.sku), csvCell(r.line), csvCell(r.description)]),
          ...r.history.flatMap((h) => [csvCell(r2(h.cases)), csvCell(r2(h.dollars))]),
          csvCell(r2(r.casesPerMonth)), csvCell(r2(r.dollarsPerMonth)),
          ...ahead.flatMap(() => [csvCell(r2(r.casesPerMonth)), csvCell(r2(r.dollarsPerMonth))]),
          ...(byCustomer ? [] : [csvCell(r.mixesPacks)]),
        ]);
      name = `remedium-forecast-${byCustomer ? "by-customer-" : customerId ? `customer-${customerId}-` : ""}${ym(ahead[0])}-to-${ym(ahead[ahead.length - 1])}.csv`;
      break;
    }
    default:
      return NextResponse.json({ error: "Unknown export" }, { status: 404 });
  }

  return new NextResponse(toCsv(header, rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
