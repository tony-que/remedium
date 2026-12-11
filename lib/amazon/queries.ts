import { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/db";

// The Amazon tab. Sales (orders, units, revenue) come from the orders report by
// purchase date, leaving out cancelled orders. Money (fees, refunds, net
// proceeds) comes from Amazon's financial events by posted date, which is when
// Amazon actually charged or paid: an order placed on the 30th is often paid out
// the next month, so the two don't line up exactly day by day.

/** The Veeqo store for Remedium's own (merchant-fulfilled) Amazon orders: the shipments table opens on it, and the daily email covers it. */
export const FBM_STORE = "Remedium FBM";

export type AmazonRange = "30d" | "90d" | "ytd" | "12m";
export const RANGES: { key: AmazonRange; label: string }[] = [
  { key: "30d", label: "Last 30 days" },
  { key: "90d", label: "Last 90 days" },
  { key: "ytd", label: "Year to date" },
  { key: "12m", label: "Last 12 months" },
];

/** [from, to) as Central-time dates (to is tomorrow), for a range ending today (YYYY-MM-DD). */
export function rangeBounds(range: AmazonRange, today: string): { from: string; to: string } {
  const t = new Date(`${today}T00:00:00Z`);
  const back = (days: number) => new Date(t.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const to = new Date(t.getTime() + 86_400_000).toISOString().slice(0, 10);
  if (range === "ytd") return { from: `${today.slice(0, 4)}-01-01`, to };
  if (range === "12m") {
    // The current month and the 11 before it.
    const first = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 11, 1));
    return { from: first.toISOString().slice(0, 10), to };
  }
  return { from: back(range === "30d" ? 29 : 89), to };
}

const num = (v: Prisma.Decimal | number | bigint | null | undefined) => (v === null || v === undefined ? 0 : Number(v));
/** A Central-time date as the instant it starts. */
const centralStart = (ymd: string) => Prisma.sql`(${ymd}::date::timestamp AT TIME ZONE 'America/Chicago')`;
const NOT_CANCELLED = Prisma.sql`order_status <> 'Cancelled' AND COALESCE(item_status, '') <> 'Cancelled'`;

export interface AmazonTotals {
  orders: number;
  units: number;
  revenue: number;
  fbaUnits: number;
  grossSales: number;
  refunds: number;
  fees: number;
  other: number;
  net: number;
}

export async function amazonTotals(from: string, to: string): Promise<AmazonTotals> {
  const [o] = await prisma.$queryRaw<{ orders: bigint; units: bigint | null; revenue: Prisma.Decimal | null; fba: bigint | null }[]>`
    SELECT count(DISTINCT order_id) orders, sum(quantity) units, sum(item_price) revenue,
           sum(quantity) FILTER (WHERE fulfillment = 'Amazon') fba
    FROM amazon_order_lines
    WHERE purchase_date >= ${centralStart(from)} AND purchase_date < ${centralStart(to)} AND ${NOT_CANCELLED}`;
  const [m] = await prisma.$queryRaw<{ gross: Prisma.Decimal | null; refunds: Prisma.Decimal | null; fees: Prisma.Decimal | null; net: Prisma.Decimal | null }[]>`
    SELECT sum(amount) FILTER (WHERE category = 'sales' AND event_type = 'shipment') gross,
           sum(amount) FILTER (WHERE category = 'sales' AND event_type IN ('refund', 'guarantee_claim', 'chargeback')) refunds,
           sum(amount) FILTER (WHERE category = 'fee') fees,
           sum(amount) net
    FROM amazon_finance_lines
    WHERE posted_date >= ${centralStart(from)} AND posted_date < ${centralStart(to)}`;
  const gross = num(m.gross);
  const refunds = num(m.refunds);
  const fees = num(m.fees);
  const net = num(m.net);
  return {
    orders: Number(o.orders),
    units: num(o.units),
    revenue: num(o.revenue),
    fbaUnits: num(o.fba),
    grossSales: gross,
    refunds,
    fees,
    other: net - gross - refunds - fees,
    net,
  };
}

export interface AmazonMonth {
  month: string;
  revenue: number;
  units: number;
  net: number;
  fees: number;
}

export async function amazonMonthly(from: string, to: string): Promise<AmazonMonth[]> {
  const sales = await prisma.$queryRaw<{ month: Date; revenue: Prisma.Decimal | null; units: bigint | null }[]>`
    SELECT date_trunc('month', purchase_date AT TIME ZONE 'America/Chicago')::date AS month, sum(item_price) revenue, sum(quantity) units
    FROM amazon_order_lines
    WHERE purchase_date >= ${centralStart(from)} AND purchase_date < ${centralStart(to)} AND ${NOT_CANCELLED}
    GROUP BY 1`;
  const money = await prisma.$queryRaw<{ month: Date; net: Prisma.Decimal | null; fees: Prisma.Decimal | null }[]>`
    SELECT date_trunc('month', posted_date AT TIME ZONE 'America/Chicago')::date AS month, sum(amount) net, sum(amount) FILTER (WHERE category = 'fee') fees
    FROM amazon_finance_lines
    WHERE posted_date >= ${centralStart(from)} AND posted_date < ${centralStart(to)}
    GROUP BY 1`;
  const byMonth = new Map<string, AmazonMonth>();
  const get = (d: Date) => {
    const k = d.toISOString().slice(0, 10);
    if (!byMonth.has(k)) byMonth.set(k, { month: k, revenue: 0, units: 0, net: 0, fees: 0 });
    return byMonth.get(k)!;
  };
  for (const s of sales) Object.assign(get(s.month), { revenue: num(s.revenue), units: num(s.units) });
  for (const m of money) Object.assign(get(m.month), { net: num(m.net), fees: num(m.fees) });
  return [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
}

export interface AmazonSkuRow {
  sku: string;
  productName: string | null;
  orders: number;
  units: number;
  fbaUnits: number;
  revenue: number;
  fees: number;
  refunds: number;
  net: number;
}

export async function amazonSkus(from: string, to: string): Promise<AmazonSkuRow[]> {
  const sales = await prisma.$queryRaw<{ sku: string; name: string | null; orders: bigint; units: bigint | null; fba: bigint | null; revenue: Prisma.Decimal | null }[]>`
    SELECT sku, max(product_name) name, count(DISTINCT order_id) orders, sum(quantity) units,
           sum(quantity) FILTER (WHERE fulfillment = 'Amazon') fba, sum(item_price) revenue
    FROM amazon_order_lines
    WHERE purchase_date >= ${centralStart(from)} AND purchase_date < ${centralStart(to)} AND ${NOT_CANCELLED}
    GROUP BY sku`;
  const money = await prisma.$queryRaw<{ sku: string; fees: Prisma.Decimal | null; refunds: Prisma.Decimal | null; net: Prisma.Decimal | null }[]>`
    SELECT sku, sum(amount) FILTER (WHERE category = 'fee') fees,
           sum(amount) FILTER (WHERE category = 'sales' AND event_type IN ('refund', 'guarantee_claim', 'chargeback')) refunds,
           sum(amount) net
    FROM amazon_finance_lines
    WHERE sku IS NOT NULL AND posted_date >= ${centralStart(from)} AND posted_date < ${centralStart(to)}
    GROUP BY sku`;
  const rows = new Map<string, AmazonSkuRow>();
  const get = (sku: string) => {
    if (!rows.has(sku)) rows.set(sku, { sku, productName: null, orders: 0, units: 0, fbaUnits: 0, revenue: 0, fees: 0, refunds: 0, net: 0 });
    return rows.get(sku)!;
  };
  for (const s of sales) Object.assign(get(s.sku), { productName: s.name, orders: Number(s.orders), units: num(s.units), fbaUnits: num(s.fba), revenue: num(s.revenue) });
  for (const m of money) Object.assign(get(m.sku), { fees: num(m.fees), refunds: num(m.refunds), net: num(m.net) });
  return [...rows.values()].sort((a, b) => b.revenue - a.revenue || b.net - a.net);
}

export async function amazonFeeTypes(from: string, to: string): Promise<{ type: string; amount: number }[]> {
  const rows = await prisma.$queryRaw<{ type: string; amount: Prisma.Decimal }[]>`
    SELECT type, sum(amount) amount FROM amazon_finance_lines
    WHERE category = 'fee' AND posted_date >= ${centralStart(from)} AND posted_date < ${centralStart(to)}
    GROUP BY type HAVING sum(amount) <> 0 ORDER BY sum(amount)`;
  return rows.map((r) => ({ type: r.type, amount: num(r.amount) }));
}

export interface ShippedRow {
  orderNumber: string | null;
  channel: string | null;
  shippedAt: Date | null;
  carrier: string | null;
  service: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  shipTo: string | null;
  shipToName: string | null;
  shipToAddress: string | null;
  skus: string | null;
  units: number;
}

/** Veeqo stores (sales channels) with shipments in the range, busiest first. */
export async function veeqoStores(from: string, to: string): Promise<{ store: string; shipments: number }[]> {
  const rows = await prisma.$queryRaw<{ store: string; n: bigint }[]>`
    SELECT channel AS store, count(*) AS n FROM veeqo_shipments
    WHERE channel IS NOT NULL AND shipped_at >= ${centralStart(from)} AND shipped_at < ${centralStart(to)}
    GROUP BY channel ORDER BY count(*) DESC, channel`;
  return rows.map((r) => ({ store: r.store, shipments: Number(r.n) }));
}

/** Orders Remedium shipped through Veeqo, newest first, optionally from one store. */
export async function veeqoShipped(from: string, to: string, store: string | null = null, limit = 300): Promise<{ rows: ShippedRow[]; total: number }> {
  const where = Prisma.sql`shipped_at >= ${centralStart(from)} AND shipped_at < ${centralStart(to)}${store ? Prisma.sql` AND channel = ${store}` : Prisma.empty}`;
  const [c] = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) n FROM veeqo_shipments WHERE ${where}`;
  const rows = await prisma.$queryRaw<ShippedRow[]>`
    SELECT order_number "orderNumber", channel, shipped_at "shippedAt", carrier, service, tracking_number "trackingNumber",
           tracking_url "trackingUrl", ship_to "shipTo", ship_to_name "shipToName", ship_to_address "shipToAddress", skus, units
    FROM veeqo_shipments WHERE ${where} ORDER BY shipped_at DESC NULLS LAST LIMIT ${limit}`;
  return { rows, total: Number(c.n) };
}

export interface FbaOrderRow {
  orderId: string;
  purchaseDate: Date;
  status: string;
  skus: string;
  units: number;
  shipTo: string | null;
}

/** Orders Amazon fulfilled (FBA), newest first. */
export async function fbaOrders(from: string, to: string, limit = 100): Promise<{ rows: FbaOrderRow[]; total: number }> {
  const where = Prisma.sql`fulfillment = 'Amazon' AND purchase_date >= ${centralStart(from)} AND purchase_date < ${centralStart(to)}`;
  const [c] = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(DISTINCT order_id) n FROM amazon_order_lines WHERE ${where}`;
  const rows = await prisma.$queryRaw<{ orderId: string; purchaseDate: Date; status: string; skus: string; units: bigint; shipTo: string | null }[]>`
    SELECT order_id "orderId", min(purchase_date) "purchaseDate", max(order_status) status, string_agg(DISTINCT sku, ', ') skus,
           sum(quantity) units, max(concat_ws(', ', ship_city, ship_state)) "shipTo"
    FROM amazon_order_lines WHERE ${where}
    GROUP BY order_id ORDER BY min(purchase_date) DESC LIMIT ${limit}`;
  return { rows: rows.map((r) => ({ ...r, units: Number(r.units), shipTo: r.shipTo || null })), total: Number(c.n) };
}

export async function amazonStatus() {
  const [states, lastRun, lastOk] = await Promise.all([
    prisma.amazonSyncState.findMany(),
    prisma.amazonSyncRun.findFirst({ orderBy: { startedAt: "desc" } }),
    prisma.amazonSyncRun.findFirst({ where: { status: "succeeded" }, orderBy: { startedAt: "desc" } }),
  ]);
  const cursor = (s: string) => states.find((x) => x.stream === s)?.cursor ?? null;
  return { orders: cursor("orders"), finances: cursor("finances"), veeqo: cursor("veeqo"), lastRun, lastOk };
}
