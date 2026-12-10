import { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import type { HcaUsageRow } from "./usage-file";

// HCA implementation: for each HCA supply-chain location and Remedium SKU,
// how much is being bought now compared with HCA's annual usage.
//
// * Expected: HCA's annualized usage, in eaches, summed over the file's rows
//   for that location and SKU (one row per division and competitor item).
// * Actual: eaches sold to the QuickBooks customers linked to the location,
//   credit memos netted, from the first order of that SKU (go-live) to today,
//   annualized: eaches × 365 ÷ days since go-live. Fewer than 90 days count
//   as 90, so one early order doesn't look like a full year's run rate.
// * Status: Implemented at 80% of expected or more, Partial from 20%, Not
//   started below 20% or with no orders; "Not linked" when the location has no
//   customer linked yet.

export const IMPLEMENTED_AT = 0.8;
export const PARTIAL_AT = 0.2;
export const MIN_DAYS = 90;

export type HcaStatus = "implemented" | "partial" | "not_started" | "not_linked";

export const STATUS_LABEL: Record<HcaStatus, string> = {
  implemented: "Implemented",
  partial: "Partial",
  not_started: "Not started",
  not_linked: "Not linked",
};

export interface HcaCell {
  location: string;
  sku: string;
  divisions: string[];
  expected: number;
  goLive: string | null;
  eachesSinceGoLive: number;
  annualized: number;
  /** annualized ÷ expected; null when nothing is expected. */
  pct: number | null;
  status: HcaStatus;
  /** Some sales of this SKU have no eaches conversion, so they count as 0. */
  missingConversion: boolean;
}

const MS_DAY = 86_400_000;
const dayNum = (ymd: string) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) / MS_DAY;

export function statusOf(pct: number | null, linked: boolean): HcaStatus {
  if (!linked) return "not_linked";
  if (pct === null || pct < PARTIAL_AT) return "not_started";
  return pct >= IMPLEMENTED_AT ? "implemented" : "partial";
}

export interface HcaTotal {
  /** HCA annual usage over the cells counted (linked locations only). */
  expected: number;
  /** Annualized purchases, each cell counted up to its own usage. */
  captured: number;
  /** captured ÷ expected; null when nothing is counted. */
  pct: number | null;
  status: HcaStatus;
}

/**
 * Overall implementation for a set of cells (a location's row, a SKU's column, or
 * all): annualized purchases ÷ HCA usage, each cell capped at 100% so buying extra
 * of one SKU doesn't hide another that isn't bought. Unlinked locations don't count.
 */
export function totalOf(cells: HcaCell[]): HcaTotal {
  const counted = cells.filter((c) => c.status !== "not_linked");
  const expected = counted.reduce((t, c) => t + c.expected, 0);
  const captured = counted.reduce((t, c) => t + Math.min(c.annualized, c.expected), 0);
  const pct = expected > 0 ? captured / expected : null;
  return { expected, captured, pct, status: statusOf(pct, counted.length > 0) };
}

/** Eaches since go-live scaled to a year (at least MIN_DAYS counted). */
export function annualize(eaches: number, goLive: string | null, today: string): number {
  if (!goLive) return 0;
  const days = Math.max(MIN_DAYS, dayNum(today) - dayNum(goLive) + 1);
  return (eaches * 365) / days;
}

export async function hcaImplementation(today: string) {
  const [usage, links, actuals] = await Promise.all([
    prisma.$queryRaw<{ location: string; sku: string; expected: Prisma.Decimal; divisions: string[] }[]>`
      SELECT location, sku, sum(annual_eaches) AS expected, array_agg(DISTINCT division ORDER BY division) AS divisions
        FROM hca_usage GROUP BY location, sku`,
    prisma.$queryRaw<{ location: string; customer_qbo_id: string; customer: string }[]>`
      SELECT l.location, l.customer_qbo_id, coalesce(c.display_name, '(customer ' || l.customer_qbo_id || ')') AS customer
        FROM hca_location_customers l LEFT JOIN customers c ON c.qbo_id = l.customer_qbo_id
       ORDER BY l.location, customer`,
    prisma.$queryRaw<{ location: string; sku: string; go_live: Date | null; eaches: Prisma.Decimal | null; missing: boolean }[]>`
      SELECT l.location, upper(s.base_sku) AS sku,
             min(s.txn_date) FILTER (WHERE s.qty > 0) AS go_live,
             sum(s.eaches) AS eaches,
             bool_or(NOT s.has_conversion) AS missing
        FROM sales_lines s
        JOIN hca_location_customers l ON l.customer_qbo_id = s.customer_qbo_id
       WHERE s.is_product AND upper(s.base_sku) IN (SELECT DISTINCT sku FROM hca_usage)
       GROUP BY l.location, upper(s.base_sku)`,
  ]);

  const linked = new Map<string, { id: string; name: string }[]>();
  for (const l of links) linked.set(l.location, [...(linked.get(l.location) ?? []), { id: l.customer_qbo_id, name: l.customer }]);
  const act = new Map(actuals.map((a) => [`${a.location}|${a.sku}`, a]));

  const cells: HcaCell[] = usage.map((u) => {
    const a = act.get(`${u.location}|${u.sku}`);
    const goLive = a?.go_live ? a.go_live.toISOString().slice(0, 10) : null;
    const eaches = Number(a?.eaches ?? 0);
    const annualized = annualize(eaches, goLive, today);
    const expected = Number(u.expected);
    const pct = expected > 0 ? annualized / expected : null;
    return {
      location: u.location,
      sku: u.sku,
      divisions: u.divisions,
      expected,
      goLive,
      eachesSinceGoLive: eaches,
      annualized,
      pct,
      status: statusOf(pct, linked.has(u.location)),
      missingConversion: !!a?.missing,
    };
  });

  const byTotal = (key: "location" | "sku") => {
    const t = new Map<string, number>();
    for (const c of cells) t.set(c[key], (t.get(c[key]) ?? 0) + c.expected);
    return [...t.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
  };
  return {
    cells,
    locations: byTotal("location").map((name) => ({
      name,
      customers: linked.get(name) ?? [],
      divisions: [...new Set(cells.filter((c) => c.location === name).flatMap((c) => c.divisions))],
    })),
    skus: byTotal("sku"),
  };
}

// ---------------------------------------------------------------------------
// Admin: the usage file and the location ↔ customer links
// ---------------------------------------------------------------------------

export class HcaError extends Error {}

export async function replaceHcaUsage(actor: string, rows: HcaUsageRow[]) {
  const before = await prisma.hcaUsage.count();
  await prisma.$transaction([
    prisma.hcaUsage.deleteMany({}),
    prisma.hcaUsage.createMany({
      data: rows.map((r) => ({ ...r, annualEaches: new Prisma.Decimal(r.annualEaches.toFixed(2)), uploadedBy: actor })),
    }),
  ]);
  const locations = new Set(rows.map((r) => r.location)).size;
  const skus = new Set(rows.map((r) => r.sku)).size;
  await audit(actor, "hca_usage_replaced", { rows: rows.length, before, locations, skus });
  return { rows: rows.length, locations, skus };
}

export async function linkCustomer(actor: string, location: string, customerQboId: string) {
  const loc = location.trim().toUpperCase();
  if (!(await prisma.hcaUsage.findFirst({ where: { location: loc }, select: { id: true } }))) throw new HcaError(`${location} isn't in HCA's usage file.`);
  const customer = await prisma.customer.findUnique({ where: { qboId: customerQboId } });
  if (!customer) throw new HcaError("That customer isn't in the synced QuickBooks data.");
  const other = await prisma.hcaLocationCustomer.findUnique({ where: { customerQboId } });
  if (other && other.location !== loc) throw new HcaError(`${customer.displayName} is already linked to ${other.location}. Unlink it there first.`);
  if (other) return customer.displayName;
  await prisma.hcaLocationCustomer.create({ data: { location: loc, customerQboId, linkedBy: actor } });
  await audit(actor, "hca_location_linked", { location: loc, customer: customer.displayName });
  return customer.displayName;
}

export async function unlinkCustomer(actor: string, location: string, customerQboId: string) {
  const { count } = await prisma.hcaLocationCustomer.deleteMany({ where: { location, customerQboId } });
  if (count) await audit(actor, "hca_location_unlinked", { location, customerQboId });
  return count;
}

const STOP = new Set(["SUPPLY", "CHAIN", "SUPPLYCHAIN", "CH", "RDC", "CENTER", "THE", "OF"]);

/** The words of a location name that identify it, e.g. "LAKELAND" from "LAKELAND SUPPLYCHAIN RDC". */
export function locationWords(location: string): string[] {
  return location
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w));
}

/** Customers whose name contains every identifying word of the location, HCA-named ones first. */
export function suggestCustomers<T extends { name: string }>(location: string, customers: T[]): T[] {
  const words = locationWords(location);
  if (words.length === 0) return [];
  const hits = customers.filter((c) => {
    const n = c.name.toUpperCase();
    return words.every((w) => n.includes(w));
  });
  return hits.sort((a, b) => Number(/HCA/i.test(b.name)) - Number(/HCA/i.test(a.name)) || a.name.localeCompare(b.name));
}

const key = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Links customers to HCA locations from the mapping file. A customer is
 * matched by its QuickBooks name (case and spacing ignored) and moved to the
 * file's location if it was linked elsewhere. Rows that don't match are
 * returned so they can be fixed; nothing else is changed.
 */
export async function linkFromMapping(actor: string, rows: { customer: string; location: string }[]) {
  const [customers, locs] = await Promise.all([
    prisma.customer.findMany({ select: { qboId: true, displayName: true } }),
    prisma.$queryRaw<{ location: string }[]>`SELECT DISTINCT location FROM hca_usage`,
  ]);
  const byName = new Map<string, string[]>();
  for (const c of customers) byName.set(key(c.displayName), [...(byName.get(key(c.displayName)) ?? []), c.qboId]);
  const known = new Set(locs.map((l) => l.location));
  const unknownCustomers: string[] = [];
  const unknownLocations = new Set<string>();
  const ambiguous: string[] = [];
  const links = new Map<string, string>(); // customer id → location
  for (const r of rows) {
    if (!known.has(r.location)) {
      unknownLocations.add(r.location);
      continue;
    }
    const ids = byName.get(key(r.customer)) ?? [];
    if (ids.length === 0) unknownCustomers.push(r.customer);
    else if (ids.length > 1) ambiguous.push(r.customer);
    else links.set(ids[0], r.location);
  }
  await prisma.$transaction([
    prisma.hcaLocationCustomer.deleteMany({ where: { customerQboId: { in: [...links.keys()] } } }),
    prisma.hcaLocationCustomer.createMany({ data: [...links.entries()].map(([customerQboId, location]) => ({ location, customerQboId, linkedBy: actor })) }),
  ]);
  await audit(actor, "hca_location_linked", { fromFile: true, linked: links.size, unknownCustomers: unknownCustomers.length, unknownLocations: unknownLocations.size });
  return { linked: links.size, unknownCustomers, unknownLocations: [...unknownLocations], ambiguous };
}
