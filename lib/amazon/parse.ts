import type { ChargeComponent, FeeComponent, FinancialEvents, ShipmentEvent, ShipmentItem } from "./spapi";

// Turns Amazon's all-orders report and financial events into rows to store.

export interface AmazonOrderLine {
  orderId: string;
  purchaseDate: Date;
  lastUpdated: Date | null;
  orderStatus: string;
  /** "Amazon" (FBA) or "Merchant" (we ship). */
  fulfillment: string;
  salesChannel: string | null;
  sku: string;
  asin: string | null;
  productName: string | null;
  itemStatus: string | null;
  quantity: number;
  itemPrice: number;
  itemTax: number;
  shippingPrice: number;
  promotionDiscount: number;
  shipCity: string | null;
  shipState: string | null;
}

const n = (s: string | undefined) => {
  const v = Number((s ?? "").replace(/,/g, ""));
  return Number.isFinite(v) ? v : 0;
};
const d = (s: string | undefined) => {
  if (!s) return null;
  const t = new Date(s);
  return Number.isNaN(t.getTime()) ? null : t;
};
const blank = (s: string | undefined) => (s?.trim() ? s.trim() : null);

/** Rows of the GET_FLAT_FILE_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL report (tab-separated, one row per order item). */
export function parseOrdersReport(text: string): AmazonOrderLine[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length === 0) return [];
  const head = lines[0].split("\t").map((h) => h.trim().toLowerCase());
  const col = (row: string[], name: string) => {
    const i = head.indexOf(name);
    return i < 0 ? undefined : row[i];
  };
  const out: AmazonOrderLine[] = [];
  for (const line of lines.slice(1)) {
    const r = line.split("\t");
    const orderId = blank(col(r, "amazon-order-id"));
    const sku = blank(col(r, "sku"));
    const purchaseDate = d(col(r, "purchase-date"));
    if (!orderId || !sku || !purchaseDate) continue;
    out.push({
      orderId,
      purchaseDate,
      lastUpdated: d(col(r, "last-updated-date")),
      orderStatus: blank(col(r, "order-status")) ?? "Unknown",
      fulfillment: blank(col(r, "fulfillment-channel")) ?? "Unknown",
      salesChannel: blank(col(r, "sales-channel")),
      sku,
      asin: blank(col(r, "asin")),
      productName: blank(col(r, "product-name"))?.slice(0, 300) ?? null,
      itemStatus: blank(col(r, "item-status")),
      quantity: n(col(r, "quantity")),
      itemPrice: n(col(r, "item-price")),
      itemTax: n(col(r, "item-tax")),
      shippingPrice: n(col(r, "shipping-price")),
      promotionDiscount: n(col(r, "item-promotion-discount")) + n(col(r, "ship-promotion-discount")),
      shipCity: blank(col(r, "ship-city")),
      shipState: blank(col(r, "ship-state")),
    });
  }
  return out;
}

/** One money movement in Amazon's financial events, signed as Amazon reports it (fees and refunds negative). */
export interface AmazonFinanceLine {
  postedDate: Date;
  /** shipment, refund, guarantee_claim, chargeback, service_fee, adjustment, advertising */
  eventType: string;
  orderId: string | null;
  sku: string | null;
  /** sales (product, shipping and gift-wrap charges and promotions), tax, fee, other */
  category: "sales" | "tax" | "fee" | "other";
  /** Amazon's charge or fee type, e.g. Principal, Commission, FBAPerUnitFulfillmentFee. */
  type: string;
  quantity: number;
  amount: number;
}

const amt = (m: { CurrencyAmount?: number } | undefined) => (Number.isFinite(m?.CurrencyAmount) ? (m!.CurrencyAmount as number) : 0);
const TAX_CHARGE = /tax/i;
const SALES_CHARGE = /^(Principal|ShippingCharge|GiftWrap|ReturnShipping|Goodwill|RestockingFee|ExportCharge|CODCharge)/i;

function chargeCategory(type: string): AmazonFinanceLine["category"] {
  if (TAX_CHARGE.test(type)) return "tax";
  if (SALES_CHARGE.test(type)) return "sales";
  return "other";
}

function itemLines(eventType: string, ev: ShipmentEvent, items: ShipmentItem[] | undefined, adjustments: boolean): AmazonFinanceLine[] {
  const posted = d(ev.PostedDate);
  if (!posted) return [];
  const out: AmazonFinanceLine[] = [];
  for (const it of items ?? []) {
    const base = { postedDate: posted, eventType, orderId: ev.AmazonOrderId ?? null, sku: it.SellerSKU ?? null };
    let qtyLeft = it.QuantityShipped ?? 0;
    const charges: ChargeComponent[] = (adjustments ? it.ItemChargeAdjustmentList : it.ItemChargeList) ?? [];
    for (const c of charges) {
      const type = c.ChargeType ?? "Charge";
      const category = chargeCategory(type);
      // Units count once per item, on its Principal charge.
      const quantity = category === "sales" && /^Principal$/i.test(type) ? qtyLeft : 0;
      if (quantity) qtyLeft = 0;
      out.push({ ...base, category, type, quantity: eventType === "refund" ? -Math.abs(quantity) : quantity, amount: amt(c.ChargeAmount) });
    }
    const fees: FeeComponent[] = (adjustments ? it.ItemFeeAdjustmentList : it.ItemFeeList) ?? [];
    for (const f of fees) out.push({ ...base, category: "fee", type: f.FeeType ?? "Fee", quantity: 0, amount: amt(f.FeeAmount) });
    for (const p of (adjustments ? it.PromotionAdjustmentList : it.PromotionList) ?? []) {
      out.push({ ...base, category: "sales", type: `Promotion${p.PromotionType ? `: ${p.PromotionType}` : ""}`, quantity: 0, amount: amt(p.PromotionAmount) });
    }
    for (const w of it.ItemTaxWithheldList ?? []) {
      for (const t of w.TaxesWithheld ?? []) out.push({ ...base, category: "tax", type: `Withheld: ${t.ChargeType ?? "Tax"}`, quantity: 0, amount: amt(t.ChargeAmount) });
    }
  }
  return out.filter((l) => l.amount !== 0 || l.quantity !== 0);
}

/**
 * Every money line in a page of financial events. Sales tax collected and the
 * marketplace-facilitator tax Amazon withholds both land in "tax" and cancel out.
 * Net proceeds are the sum of everything.
 */
/** `postedFallback` dates events Amazon sends without a posted date (service fees). */
export function financeLines(ev: FinancialEvents, postedFallback: Date): AmazonFinanceLine[] {
  const out: AmazonFinanceLine[] = [];
  for (const e of ev.ShipmentEventList ?? []) out.push(...itemLines("shipment", e, e.ShipmentItemList, false));
  for (const e of ev.RefundEventList ?? []) out.push(...itemLines("refund", e, e.ShipmentItemAdjustmentList, true));
  for (const e of ev.GuaranteeClaimEventList ?? []) out.push(...itemLines("guarantee_claim", e, e.ShipmentItemAdjustmentList, true));
  for (const e of ev.ChargebackEventList ?? []) out.push(...itemLines("chargeback", e, e.ShipmentItemAdjustmentList, true));
  for (const e of ev.ServiceFeeEventList ?? []) {
    for (const f of e.FeeList ?? []) {
      const amount = amt(f.FeeAmount);
      if (amount) {
        out.push({ postedDate: postedFallback, eventType: "service_fee", orderId: e.AmazonOrderId ?? null, sku: e.SellerSKU ?? null, category: "fee", type: f.FeeType ?? e.FeeReason ?? "Service fee", quantity: 0, amount });
      }
    }
  }
  for (const e of ev.AdjustmentEventList ?? []) {
    const posted = d(e.PostedDate) ?? postedFallback;
    const items = (e.AdjustmentItemList ?? []).filter((i) => amt(i.TotalAmount));
    if (items.length) {
      for (const i of items) out.push({ postedDate: posted, eventType: "adjustment", orderId: null, sku: i.SellerSKU ?? null, category: "other", type: e.AdjustmentType ?? "Adjustment", quantity: 0, amount: amt(i.TotalAmount) });
    } else if (amt(e.AdjustmentAmount)) {
      out.push({ postedDate: posted, eventType: "adjustment", orderId: null, sku: null, category: "other", type: e.AdjustmentType ?? "Adjustment", quantity: 0, amount: amt(e.AdjustmentAmount) });
    }
  }
  for (const e of ev.ProductAdsPaymentEventList ?? []) {
    const amount = amt(e.transactionValue);
    // Ads are charged as positive values on "Charge" transactions: a cost to Remedium.
    if (amount) out.push({ postedDate: d(e.postedDate) ?? postedFallback, eventType: "advertising", orderId: null, sku: null, category: "fee", type: "Advertising", quantity: 0, amount: e.transactionType === "Charge" ? -Math.abs(amount) : amount });
  }
  return out;
}
