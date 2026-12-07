import { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { ProductLine } from "@/lib/metrics/filters";

// Forecast: each SKU's monthly cases and dollars going forward are the
// average of its last 6 full calendar months (the current month isn't full,
// so it's left out). Months with no sales count as zero. Amazon variants roll
// up under the base SKU, credit memos net out, and only product lines count,
// as on the Sales dashboard.

export const HISTORY_MONTHS = 6;
export const FORECAST_MONTHS = 12;

const pad = (n: number) => String(n).padStart(2, "0");
const monthStart = (y: number, m0: number) => {
  const d = new Date(Date.UTC(y, m0, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-01`;
};

/** First days of the last `n` full months before today's month, oldest first. */
export function historyMonths(today: string, n = HISTORY_MONTHS): string[] {
  const y = +today.slice(0, 4);
  const m0 = +today.slice(5, 7) - 1;
  return Array.from({ length: n }, (_, i) => monthStart(y, m0 - n + i));
}

/** First days of the next `n` months, starting with today's month. */
export function forecastMonths(today: string, n = FORECAST_MONTHS): string[] {
  const y = +today.slice(0, 4);
  const m0 = +today.slice(5, 7) - 1;
  return Array.from({ length: n }, (_, i) => monthStart(y, m0 + i));
}

export interface MonthSales {
  sku: string;
  /** YYYY-MM-01 */
  month: string;
  line: ProductLine | null;
  description: string | null;
  cases: number;
  dollars: number;
  packs: boolean;
}

export interface ForecastRow {
  sku: string;
  line: ProductLine | null;
  description: string | null;
  /** Cases and dollars sold in each history month, oldest first. */
  history: { month: string; cases: number; dollars: number }[];
  /** Forecast per month: the history average. */
  casesPerMonth: number;
  dollarsPerMonth: number;
  /** Dollars per case over the history; null without cases. */
  avgPrice: number | null;
  /** Some lines were sold as packs, so "cases" mixes packs and cases. */
  mixesPacks: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function buildForecast(sales: MonthSales[], months: string[]): ForecastRow[] {
  const bySku = new Map<string, MonthSales[]>();
  for (const s of sales) {
    if (!months.includes(s.month)) continue;
    const list = bySku.get(s.sku) ?? [];
    list.push(s);
    bySku.set(s.sku, list);
  }
  const rows: ForecastRow[] = [];
  for (const [sku, list] of bySku) {
    const history = months.map((month) => {
      const ms = list.filter((s) => s.month === month);
      return { month, cases: round2(ms.reduce((t, s) => t + s.cases, 0)), dollars: round2(ms.reduce((t, s) => t + s.dollars, 0)) };
    });
    const cases = history.reduce((t, h) => t + h.cases, 0);
    const dollars = history.reduce((t, h) => t + h.dollars, 0);
    const latest = [...list].sort((a, b) => b.month.localeCompare(a.month));
    rows.push({
      sku,
      line: latest.find((s) => s.line)?.line ?? null,
      description: latest.find((s) => s.description)?.description ?? null,
      history,
      casesPerMonth: cases / months.length,
      dollarsPerMonth: dollars / months.length,
      avgPrice: cases > 0 ? dollars / cases : null,
      mixesPacks: list.some((s) => s.packs) && list.some((s) => !s.packs),
    });
  }
  return rows.sort((a, b) => b.dollarsPerMonth - a.dollarsPerMonth || a.sku.localeCompare(b.sku));
}

/** Monthly product sales by base SKU over the history months, then the forecast; one customer's only when `customerId` is given. */
export async function skuForecast(today: string, customerId: string | null = null): Promise<{ months: string[]; rows: ForecastRow[] }> {
  const months = historyMonths(today);
  const end = forecastMonths(today, 1)[0];
  const forCustomer = customerId ? Prisma.sql`AND customer_qbo_id = ${customerId}` : Prisma.empty;
  const raw = await prisma.$queryRaw<
    { sku: string; month: Date; line: string | null; description: string | null; cases: Prisma.Decimal | null; dollars: Prisma.Decimal | null; packs: boolean }[]
  >`
    SELECT base_sku AS sku, month, max(product_line) AS line,
           (array_agg(description ORDER BY txn_date DESC, line_id DESC) FILTER (WHERE description IS NOT NULL))[1] AS description,
           sum(qty) AS cases, sum(amount) AS dollars, bool_or(is_pack_variant) AS packs
      FROM sales_lines
     WHERE is_product AND txn_date >= ${months[0]}::date AND txn_date < ${end}::date ${forCustomer}
     GROUP BY base_sku, month, is_pack_variant`;
  const sales: MonthSales[] = raw.map((r) => ({
    sku: r.sku,
    month: r.month.toISOString().slice(0, 10),
    line: (r.line as ProductLine | null) ?? null,
    description: r.description,
    cases: Number(r.cases ?? 0),
    dollars: Number(r.dollars ?? 0),
    packs: r.packs,
  }));
  return { months, rows: buildForecast(sales, months) };
}

/**
 * The same forecast by customer: each customer's product cases and sales per
 * month, averaged over the history months. In the rows, `sku` is the
 * customer's QuickBooks id and `description` its name. `line` limits it to one
 * product line's sales.
 */
export async function customerForecast(today: string, line: ProductLine | null = null): Promise<{ months: string[]; rows: ForecastRow[] }> {
  const months = historyMonths(today);
  const end = forecastMonths(today, 1)[0];
  const forLine = line ? Prisma.sql`AND s.product_line = ${line}` : Prisma.empty;
  const raw = await prisma.$queryRaw<{ id: string; name: string; month: Date; cases: Prisma.Decimal | null; dollars: Prisma.Decimal | null; packs: boolean }[]>`
    SELECT s.customer_qbo_id AS id, max(s.customer_name) AS name,
           s.month, sum(s.qty) AS cases, sum(s.amount) AS dollars, bool_or(s.is_pack_variant) AS packs
      FROM sales_lines s
     WHERE s.is_product AND s.txn_date >= ${months[0]}::date AND s.txn_date < ${end}::date ${forLine}
     GROUP BY s.customer_qbo_id, s.month`;
  const sales: MonthSales[] = raw.map((r) => ({
    sku: r.id,
    month: r.month.toISOString().slice(0, 10),
    line: null,
    description: r.name,
    cases: Number(r.cases ?? 0),
    dollars: Number(r.dollars ?? 0),
    packs: r.packs,
  }));
  return { months, rows: buildForecast(sales, months) };
}
