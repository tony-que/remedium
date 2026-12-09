import { prisma } from "@/lib/db";

// The Shipments tab: one row per tracking number, grouped by where it stands.

export type ShipmentState = "problem" | "late" | "out" | "transit" | "pending" | "delivered";

export const STATE_LABEL: Record<ShipmentState, string> = {
  problem: "Exception",
  late: "Past estimated date",
  out: "Out for delivery",
  transit: "In transit",
  pending: "Waiting for carrier",
  delivered: "Delivered",
};

/** Problems first, delivered last. */
const ORDER: ShipmentState[] = ["problem", "late", "out", "transit", "pending", "delivered"];

const STATUS_LABEL: Record<string, string> = {
  NotFound: "Not found yet",
  InfoReceived: "Label created",
  InTransit: "In transit",
  Expired: "No updates (expired)",
  AvailableForPickup: "Ready for pickup",
  OutForDelivery: "Out for delivery",
  DeliveryFailure: "Delivery attempt failed",
  Delivered: "Delivered",
  Exception: "Exception",
};

export interface ShipmentRow {
  invoiceQboId: string;
  docNumber: string | null;
  customerPo: string | null;
  customerName: string | null;
  txnDate: string;
  shipDate: string | null;
  shipVia: string | null;
  trackingNumber: string;
  carrier: string | null;
  state: ShipmentState;
  statusLabel: string;
  etaFrom: string | null;
  etaTo: string | null;
  lastEvent: string | null;
  lastLocation: string | null;
  lastEventAt: Date | null;
  deliveredAt: Date | null;
  checkedAt: Date | null;
  error: string | null;
}

const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** Where a shipment stands, given 17TRACK's status and today's date (YYYY-MM-DD, Central). */
export function stateOf(status: string | null, etaTo: string | null, today: string): ShipmentState {
  if (status === "Delivered") return "delivered";
  if (status === "Exception" || status === "DeliveryFailure" || status === "Expired") return "problem";
  if (etaTo && etaTo < today) return "late";
  if (status === "OutForDelivery" || status === "AvailableForPickup") return "out";
  if (status === "InTransit" || status === "InfoReceived") return "transit";
  return "pending";
}

export async function shipmentRows(today: string): Promise<ShipmentRow[]> {
  const rows = await prisma.shipment.findMany({ orderBy: [{ txnDate: "desc" }, { trackingNumber: "asc" }] });
  const out = rows.map((s): ShipmentRow => {
    const etaTo = ymd(s.etaTo);
    return {
      invoiceQboId: s.invoiceQboId,
      docNumber: s.docNumber,
      customerPo: s.customerPo,
      customerName: s.customerName,
      txnDate: ymd(s.txnDate)!,
      shipDate: ymd(s.shipDate),
      shipVia: s.shipVia,
      trackingNumber: s.trackingNumber,
      carrier: s.carrier,
      state: stateOf(s.status, etaTo, today),
      statusLabel: s.error ? "Not trackable" : s.status ? (STATUS_LABEL[s.status] ?? s.status) : s.registered ? "Waiting for first update" : "Not checked yet",
      etaFrom: ymd(s.etaFrom),
      etaTo,
      lastEvent: s.lastEvent,
      lastLocation: s.lastLocation,
      lastEventAt: s.lastEventAt,
      deliveredAt: s.deliveredAt,
      checkedAt: s.checkedAt,
      error: s.error,
    };
  });
  const rank = (r: ShipmentRow) => ORDER.indexOf(r.state);
  return out.sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (a.state === "delivered") return (b.deliveredAt?.getTime() ?? 0) - (a.deliveredAt?.getTime() ?? 0);
    const ea = a.etaFrom ?? "9999";
    const eb = b.etaFrom ?? "9999";
    return ea !== eb ? ea.localeCompare(eb) : b.txnDate.localeCompare(a.txnDate);
  });
}
