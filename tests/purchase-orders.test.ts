import { describe, expect, it } from "vitest";
import { expectedDateOf, openPoLines, parseLooseDate, type QboItemLine } from "@/lib/inventory/purchase-orders";

const line = (id: string, item: string, qty: number, linked?: { po: string; line?: string }, price?: number): QboItemLine => ({
  Id: id,
  DetailType: "ItemBasedExpenseLineDetail",
  Amount: price === undefined ? undefined : price * qty,
  ItemBasedExpenseLineDetail: { ItemRef: { value: item }, Qty: qty, UnitPrice: price },
  LinkedTxn: linked ? [{ TxnId: linked.po, TxnType: "PurchaseOrder", TxnLineId: linked.line }] : undefined,
});

describe("openPoLines", () => {
  it("keeps what's left to receive on open POs, less bills made from them", () => {
    const lines = openPoLines(
      [
        {
          Id: "p1",
          DocNumber: "1042",
          TxnDate: "2026-10-01",
          DueDate: "2026-12-30",
          POStatus: "Open",
          VendorRef: { value: "v1", name: "Acme Mfg" },
          Line: [line("1", "i1", 400, undefined, 12.5), line("2", "i2", 100), { Id: "3", DetailType: "AccountBasedExpenseLineDetail" }],
        },
        { Id: "p2", TxnDate: "2026-09-01", POStatus: "Closed", Line: [line("1", "i1", 999)] },
        { Id: "p3", TxnDate: "2026-11-01", ShipDate: "2027-01-15", Line: [line("1", "i1", 50), line("2", "i1", 50)] },
      ],
      [
        { Id: "b1", Line: [line("1", "i1", 150, { po: "p1", line: "1" })] },
        { Id: "b2", Line: [line("1", "i2", 100, { po: "p1", line: "2" })] },
        // No line id: used up against p3's i1 lines in order.
        { Id: "b3", Line: [line("1", "i1", 70, { po: "p3" })] },
      ],
    );
    expect(lines.map((l) => [l.poQboId, l.lineId, l.itemQboId, l.ordered, l.received, l.remaining, l.expectedDate])).toEqual([
      ["p1", "1", "i1", 400, 150, 250, "2026-12-30"],
      ["p3", "2", "i1", 50, 20, 30, "2027-01-15"],
    ]);
    expect(lines[0]).toMatchObject({ docNumber: "1042", vendor: "Acme Mfg", txnDate: "2026-10-01", amount: 5000, unitPrice: 12.5, openAmount: 3125 });
    expect(lines[1]).toMatchObject({ amount: null, unitPrice: null, openAmount: null });
  });
});

describe("PO line dollars", () => {
  it("works out cost per unit from the line amount when there's no unit price", () => {
    const [l] = openPoLines(
      [{ Id: "p1", TxnDate: "2026-10-01", Line: [{ Id: "1", DetailType: "ItemBasedExpenseLineDetail", Amount: 900, ItemBasedExpenseLineDetail: { ItemRef: { value: "i1" }, Qty: 300 } }] }],
      [{ Id: "b1", Line: [line("1", "i1", 100, { po: "p1", line: "1" })] }],
    );
    expect(l).toMatchObject({ remaining: 200, amount: 900, unitPrice: 3, openAmount: 600 });
  });
});

describe("lines without a quantity", () => {
  it("lists category lines and amount-only item lines by dollars, less what's been billed", () => {
    const lines = openPoLines(
      [
        {
          Id: "p9",
          DocNumber: "1384",
          TxnDate: "2026-11-01",
          Line: [
            { Id: "1", DetailType: "AccountBasedExpenseLineDetail", Amount: 5000, Description: "Tooling", AccountBasedExpenseLineDetail: { AccountRef: { value: "80", name: "Inventory Asset" } } },
            { Id: "2", DetailType: "ItemBasedExpenseLineDetail", Amount: 1200, ItemBasedExpenseLineDetail: { ItemRef: { value: "i7", name: "REMWBG22" } } },
            { Id: "3", DetailType: "AccountBasedExpenseLineDetail", Amount: 300, AccountBasedExpenseLineDetail: { AccountRef: { value: "81", name: "Freight In" } } },
          ],
        },
      ],
      [
        {
          Id: "b9",
          Line: [
            { Id: "1", DetailType: "AccountBasedExpenseLineDetail", Amount: 2000, LinkedTxn: [{ TxnId: "p9", TxnType: "PurchaseOrder", TxnLineId: "1" }] },
            { Id: "2", DetailType: "AccountBasedExpenseLineDetail", Amount: 300, LinkedTxn: [{ TxnId: "p9", TxnType: "PurchaseOrder", TxnLineId: "3" }] },
          ],
        },
      ],
    );
    expect(lines.map((l) => [l.lineId, l.itemQboId, l.itemName, l.description, l.ordered, l.remaining, l.amount, l.openAmount])).toEqual([
      ["1", null, "Inventory Asset", "Tooling", null, null, 5000, 3000],
      ["2", "i7", "REMWBG22", null, null, null, 1200, 1200],
    ]);
    expect(lines[0].docNumber).toBe("1384");
  });
});

describe("expected date", () => {
  it("reads dates typed the usual ways", () => {
    expect(["2026-12-15", "12/15/2026", "12/15/26", "12-15-2026", "Dec 15, 2026", "December 15 2026", "15 Dec 2026", "2026-12-15T00:00:00"].map(parseLooseDate)).toEqual(
      Array(8).fill("2026-12-15"),
    );
    expect(["", "soon", "13/40/2026", "2/30/2026", undefined].map(parseLooseDate)).toEqual([null, null, null, null, null]);
  });

  it("prefers an expected-date custom field, then the one dated custom field, then DueDate", () => {
    const po = { Id: "p1", TxnDate: "2026-11-01", DueDate: "2026-12-01" };
    expect(
      expectedDateOf({
        ...po,
        CustomField: [
          { DefinitionId: "1", Name: "Vendor ref", Type: "StringType", StringValue: "A-17" },
          { DefinitionId: "2", Name: "Expected Delivery Date", Type: "StringType", StringValue: "1/20/2027" },
        ],
      }),
    ).toBe("2027-01-20");
    expect(expectedDateOf({ ...po, CustomField: [{ DefinitionId: "540344", DateValue: "2027-02-03" }] })).toBe("2027-02-03");
    expect(expectedDateOf({ ...po, CustomField: [{ DefinitionId: "1", Name: "ETA", StringValue: "TBD" }] })).toBe("2026-12-01");
    expect(expectedDateOf({ Id: "p2", ShipDate: "2026-12-09" })).toBe("2026-12-09");
    expect(expectedDateOf({ Id: "p3" })).toBeNull();
  });

  it("puts it on every line of the PO", () => {
    const lines = openPoLines(
      [{ Id: "p1", TxnDate: "2026-11-01", CustomField: [{ Name: "ETA", StringValue: "2027-01-05" }], Line: [line("1", "i1", 10), line("2", "i2", 5)] }],
      [],
    );
    expect(lines.map((l) => l.expectedDate)).toEqual(["2027-01-05", "2027-01-05"]);
  });
});
