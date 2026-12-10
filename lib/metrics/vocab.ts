// The Sales and Purchasing tabs share every query, chart and table. These are
// the words (and paths) that differ between them. Pure data, usable on server and client.

import type { Measure } from "./filters";

export type Source = "sales" | "purchases";

export interface Vocab {
  source: Source;
  /** The page the filters navigate on. */
  path: string;
  party: string;
  parties: string;
  partyLower: string;
  /** "Sales $" / "Spend $" */
  money: string;
  /** "Invoices" / "Bills" */
  docs: string;
  /** "sold" / "bought" */
  verb: string;
  /** "Avg price" / "Avg cost" */
  avg: string;
  /** "SKUs bought" / "SKUs supplied" */
  partySkus: string;
  /** "No sales" / "No purchases" */
  none: string;
}

export const VOCAB: Record<Source, Vocab> = {
  sales: {
    source: "sales",
    path: "/",
    party: "Customer",
    parties: "Customers",
    partyLower: "customer",
    money: "Sales $",
    docs: "Invoices",
    verb: "sold",
    avg: "Avg price",
    partySkus: "SKUs bought",
    none: "No sales",
  },
  purchases: {
    source: "purchases",
    path: "/purchasing",
    party: "Vendor",
    parties: "Vendors",
    partyLower: "vendor",
    money: "Spend $",
    docs: "Bills",
    verb: "bought",
    avg: "Avg cost",
    partySkus: "SKUs supplied",
    none: "No purchases",
  },
};

export const measureLabel = (m: Measure, v: Vocab) => (m === "sales" ? v.money : m === "units" ? "Cases" : "Eaches");
