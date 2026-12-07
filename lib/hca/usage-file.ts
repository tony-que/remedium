import { parse } from "csv-parse/sync";

// Reads HCA's usage file, saved from Excel as CSV. HCA's own column names
// work as they are:
//   Normalized Division, Warehouse Name, Remedium Mfg Cat #,
//   Est ANNUALIZED Purchase Qty (eaches)
// and, if present, Mfg Vendor Name and Long Item Desc (the competitor item).
// Short names work too: division, location, sku, annual_eaches.

export interface HcaUsageRow {
  division: string;
  location: string;
  sku: string;
  competitorVendor: string | null;
  competitorItem: string | null;
  annualEaches: number;
}

const norm = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

const COLUMNS = {
  division: ["normalized_division", "division"],
  location: ["warehouse_name", "location", "warehouse"],
  sku: ["remedium_mfg_cat", "remedium_sku", "sku"],
  annualEaches: ["est_annualized_purchase_qty_eaches", "annual_eaches", "annualized_eaches", "annual_usage"],
  competitorVendor: ["mfg_vendor_name", "competitor_vendor"],
  competitorItem: ["long_item_desc", "competitor_item"],
} as const;

export function parseHcaUsageCsv(text: string): HcaUsageRow[] {
  const records: Record<string, string>[] = parse(text, { columns: (h: string[]) => h.map(norm), skip_empty_lines: true, trim: true, bom: true, relax_column_count: true });
  if (records.length === 0) throw new Error("The file has no rows.");
  const pick = (names: readonly string[]) => names.find((n) => n in records[0]);
  const col = {
    division: pick(COLUMNS.division),
    location: pick(COLUMNS.location),
    sku: pick(COLUMNS.sku),
    annualEaches: pick(COLUMNS.annualEaches),
    competitorVendor: pick(COLUMNS.competitorVendor),
    competitorItem: pick(COLUMNS.competitorItem),
  };
  const missing = [
    !col.location && '"Warehouse Name"',
    !col.sku && '"Remedium Mfg Cat #"',
    !col.annualEaches && '"Est ANNUALIZED Purchase Qty (eaches)"',
  ].filter(Boolean);
  if (missing.length) throw new Error(`The file is missing the ${missing.join(", ")} column${missing.length > 1 ? "s" : ""}.`);

  const rows: HcaUsageRow[] = [];
  records.forEach((r, i) => {
    const line = i + 2;
    const location = r[col.location!]?.trim();
    const sku = r[col.sku!]?.trim().toUpperCase();
    const raw = (r[col.annualEaches!] ?? "").replace(/,/g, "").trim();
    if (!location && !sku && !raw) return; // blank row
    if (!location) throw new Error(`Line ${line}: the location (Warehouse Name) is empty.`);
    if (!sku) throw new Error(`Line ${line}: the Remedium SKU is empty.`);
    const qty = Number(raw);
    if (!raw || !Number.isFinite(qty) || qty < 0) throw new Error(`Line ${line}: annual eaches "${r[col.annualEaches!]}" for ${sku} isn't a number.`);
    rows.push({
      division: (col.division && r[col.division]?.trim()) || "",
      location: location.replace(/\s+/g, " ").toUpperCase(),
      sku,
      competitorVendor: (col.competitorVendor && r[col.competitorVendor]?.trim()) || null,
      competitorItem: (col.competitorItem && r[col.competitorItem]?.trim()) || null,
      annualEaches: Math.round(qty * 100) / 100,
    });
  });
  if (rows.length === 0) throw new Error("The file has no usage rows.");
  return rows;
}
