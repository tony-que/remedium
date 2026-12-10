import { prisma } from "@/lib/db";
import type { QboClient } from "@/lib/qbo/client";
import type { QboItemLine, QboRef } from "@/lib/inventory/purchase-orders";

// Purchasing: QuickBooks bills less vendor credits, item lines only (spend on a
// SKU; category/account lines such as freight aren't read). The bill_lines
// table is rebuilt from a full re-read on every sync run: bills are few, and a
// full re-read sees deletions and edits without Change Data Capture. Nothing is
// replaced unless the re-read was complete.

export type PurchaseDocType = "bill" | "vendor_credit";

const ENTITY: Record<PurchaseDocType, string> = { bill: "Bill", vendor_credit: "VendorCredit" };

export interface QboPurchaseDoc {
  Id: string;
  DocNumber?: string;
  TxnDate?: string;
  VendorRef?: QboRef;
  Line?: QboItemLine[];
}

export interface BillLineRow {
  docType: PurchaseDocType;
  docQboId: string;
  docNumber: string | null;
  txnDate: Date;
  vendorQboId: string;
  vendorName: string | null;
  lineNum: number;
  itemQboId: string | null;
  itemName: string | null;
  qty: string;
  unitPrice: string;
  amount: string;
  description: string | null;
}

const dec = (n: number | undefined, places: number) => (Number.isFinite(n) ? (n as number) : 0).toFixed(places);

/** The item lines of one bill or vendor credit, as rows to store. */
export function billLines(docType: PurchaseDocType, d: QboPurchaseDoc): BillLineRow[] {
  const date = d.TxnDate;
  if (!date) return [];
  const out: BillLineRow[] = [];
  (d.Line ?? []).forEach((l, i) => {
    const det = l.ItemBasedExpenseLineDetail;
    if (l.DetailType !== "ItemBasedExpenseLineDetail" || !det) return;
    const amount = l.Amount ?? 0;
    const qty = det.Qty ?? (det.UnitPrice ? amount / det.UnitPrice : 0);
    out.push({
      docType,
      docQboId: d.Id,
      docNumber: d.DocNumber ?? null,
      txnDate: new Date(`${date.slice(0, 10)}T00:00:00Z`),
      vendorQboId: d.VendorRef?.value ?? "(none)",
      vendorName: d.VendorRef?.name ?? null,
      lineNum: Number(l.Id) || i + 1,
      itemQboId: det.ItemRef?.value ?? null,
      itemName: det.ItemRef?.name ?? null,
      qty: dec(qty, 2),
      unitPrice: dec(det.UnitPrice ?? (qty ? amount / qty : 0), 4),
      amount: dec(amount, 2),
      description: l.Description?.trim() || null,
    });
  });
  return out;
}

/** Re-reads every bill and vendor credit since startDate and replaces bill_lines. Returns the line count. */
export async function syncPurchases(client: QboClient, startDate: string): Promise<{ docs: number; lines: number }> {
  const rows: BillLineRow[] = [];
  let docs = 0;
  for (const docType of ["bill", "vendor_credit"] as const) {
    const entity = ENTITY[docType];
    const where = `TxnDate >= '${startDate}'`;
    const expected = await client.count(entity, where);
    const seen = new Set<string>();
    for await (const page of client.queryAll<QboPurchaseDoc>(entity, where, "TxnDate")) {
      for (const d of page) {
        seen.add(d.Id);
        rows.push(...billLines(docType, d));
      }
    }
    if (seen.size < expected) {
      throw new Error(`Re-read of ${entity} returned ${seen.size} records but QuickBooks counts ${expected}; purchasing data was left as it was.`);
    }
    docs += seen.size;
  }
  await prisma.$transaction(async (tx) => {
    await tx.billLine.deleteMany({});
    for (let i = 0; i < rows.length; i += 1000) await tx.billLine.createMany({ data: rows.slice(i, i + 1000) });
  }, { timeout: 60_000 });
  return { docs, lines: rows.length };
}
