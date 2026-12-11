// Veeqo: shipped orders with their carrier and tracking number. API key in the
// x-api-key header (VEEQO_API_KEY). Orders are paged 100 at a time; shipments
// sit under each order's allocations. Field names are read defensively since
// Veeqo's order JSON varies by channel and carrier.

export const VEEQO_BASE = "https://api.veeqo.com";
const PAGE_SIZE = 100;
const MAX_TRIES = 4;

export function veeqoKey(env: Record<string, string | undefined> = process.env): string | null {
  const k = env.VEEQO_API_KEY?.trim();
  return k ? k : null;
}

export class VeeqoError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

type Named = { name?: string | null } | null | undefined;
export interface VeeqoOrder {
  id: number;
  number?: string | null;
  status?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  shipped_at?: string | null;
  channel?: (Named & { type_code?: string | null }) | null;
  customer?: { full_name?: string | null } | null;
  deliver_to?: { city?: string | null; state?: string | null } | null;
  line_items?: { quantity?: number; sellable?: { sku_code?: string | null } | null }[] | null;
  allocations?:
    | {
        shipment?: {
          id?: number;
          created_at?: string | null;
          shipped_at?: string | null;
          tracking_number?: string | { tracking_number?: string | null } | null;
          tracking_url?: string | null;
          carrier?: Named;
          service_name?: string | null;
          delivery_method?: Named;
        } | null;
      }[]
    | null;
}

export interface VeeqoShipmentRow {
  veeqoOrderId: string;
  shipmentKey: string;
  orderNumber: string | null;
  channel: string | null;
  orderStatus: string | null;
  shippedAt: Date | null;
  carrier: string | null;
  service: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  customer: string | null;
  shipTo: string | null;
  skus: string | null;
  units: number;
}

const date = (s: string | null | undefined) => {
  if (!s) return null;
  const t = new Date(s);
  return Number.isNaN(t.getTime()) ? null : t;
};
const text = (s: string | null | undefined) => (s && s.trim() ? s.trim() : null);

/** One row per shipment on the order (an order shipped in two boxes has two). */
export function shipmentRows(o: VeeqoOrder): VeeqoShipmentRow[] {
  const skus = [...new Set((o.line_items ?? []).map((l) => l.sellable?.sku_code?.trim()).filter(Boolean))].join(", ") || null;
  const units = (o.line_items ?? []).reduce((t, l) => t + (Number(l.quantity) || 0), 0);
  const base = {
    veeqoOrderId: String(o.id),
    orderNumber: text(o.number),
    channel: text(o.channel?.name),
    orderStatus: text(o.status),
    customer: text(o.customer?.full_name),
    shipTo: [text(o.deliver_to?.city), text(o.deliver_to?.state)].filter(Boolean).join(", ") || null,
    skus,
    units,
  };
  const ships = (o.allocations ?? []).map((a) => a.shipment).filter((s): s is NonNullable<typeof s> => !!s);
  if (ships.length === 0) {
    return [{ ...base, shipmentKey: "order", shippedAt: date(o.shipped_at), carrier: null, service: null, trackingNumber: null, trackingUrl: null }];
  }
  return ships.map((s, i) => ({
    ...base,
    shipmentKey: s.id ? String(s.id) : `#${i + 1}`,
    shippedAt: date(s.shipped_at) ?? date(s.created_at) ?? date(o.shipped_at),
    carrier: text(s.carrier?.name),
    service: text(s.service_name) ?? text(s.delivery_method?.name),
    trackingNumber: typeof s.tracking_number === "string" ? text(s.tracking_number) : text(s.tracking_number?.tracking_number),
    trackingUrl: text(s.tracking_url),
  }));
}

export class VeeqoClient {
  requests = 0;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly key: string,
    opts: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
  ) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async get<T>(path: string, query: Record<string, string>): Promise<T> {
    const url = new URL(path, VEEQO_BASE);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    for (let attempt = 1; ; attempt++) {
      this.requests++;
      const res = await this.fetchImpl(url, { headers: { "x-api-key": this.key, accept: "application/json" }, cache: "no-store" });
      if ((res.status === 429 || res.status >= 500) && attempt < MAX_TRIES) {
        await this.sleep(1500 * 2 ** (attempt - 1));
        continue;
      }
      if (!res.ok) {
        const body = (await res.text().catch(() => "")).slice(0, 200);
        throw new VeeqoError(
          res.status === 401 ? "Veeqo refused the API key (HTTP 401). Check VEEQO_API_KEY in Vercel." : `Veeqo ${url.pathname} failed (HTTP ${res.status})${body ? `: ${body}` : ""}`,
          res.status,
        );
      }
      return (await res.json()) as T;
    }
  }

  /** Shipped orders updated since `since`, a page at a time. */
  async *shippedOrders(since: Date): AsyncGenerator<VeeqoOrder[]> {
    for (let page = 1; ; page++) {
      const rows = await this.get<VeeqoOrder[]>("/orders", {
        status: "shipped",
        updated_at_min: since.toISOString().replace("T", " ").slice(0, 19),
        page_size: String(PAGE_SIZE),
        page: String(page),
      });
      if (!Array.isArray(rows) || rows.length === 0) return;
      yield rows;
      if (rows.length < PAGE_SIZE) return;
    }
  }
}
