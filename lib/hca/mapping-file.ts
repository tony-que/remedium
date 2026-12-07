import { parse } from "csv-parse/sync";

// Reads the file that maps individual HCA facilities (QuickBooks customers) to
// the HCA warehouse location they're supplied through, saved as CSV:
//   customer,warehouse
//   HCA Florida Brandon Hospital,LAKELAND SUPPLYCHAIN RDC
// Accepted column names: customer / customer_name / location / facility for the
// QuickBooks customer, and warehouse / warehouse_name / hca_location / central_warehouse
// for HCA's location.

export interface HcaMappingRow {
  customer: string;
  location: string;
}

const norm = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const CUSTOMER = ["customer", "customer_name", "quickbooks_customer", "facility", "location", "location_name"];
const WAREHOUSE = ["warehouse", "warehouse_name", "hca_location", "central_warehouse", "central_warehouse_location", "supply_chain"];

export function parseHcaMappingCsv(text: string): HcaMappingRow[] {
  const records: Record<string, string>[] = parse(text, { columns: (h: string[]) => h.map(norm), skip_empty_lines: true, trim: true, bom: true, relax_column_count: true });
  if (records.length === 0) throw new Error("The file has no rows.");
  const wh = WAREHOUSE.find((c) => c in records[0]);
  const cu = CUSTOMER.find((c) => c in records[0] && c !== wh);
  if (!cu || !wh) throw new Error('The file needs a customer column (e.g. "customer") and a warehouse column (e.g. "warehouse").');
  const rows: HcaMappingRow[] = [];
  records.forEach((r, i) => {
    const customer = r[cu]?.trim();
    const location = r[wh]?.trim().replace(/\s+/g, " ").toUpperCase();
    if (!customer && !location) return;
    if (!customer || !location) throw new Error(`Line ${i + 2}: both the customer and the warehouse are needed.`);
    rows.push({ customer, location });
  });
  if (rows.length === 0) throw new Error("The file has no rows.");
  return rows;
}
