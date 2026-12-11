import { gunzipSync } from "node:zlib";

// Amazon Selling Partner API (SP-API), North America, as a private (self-
// authorized) application on Remedium's own Seller Central account. Access
// tokens come from Login with Amazon using the app's client ID / secret and the
// refresh token from self-authorization; no AWS signing is needed. Reads only:
// the all-orders report (sales) and financial events (fees, refunds, net).

export const LWA_TOKEN_URL = "https://api.amazon.com/auth/o2/token";
export const SPAPI_BASE = "https://sellingpartnerapi-na.amazon.com";
/** Amazon.com (US). */
export const US_MARKETPLACE = "ATVPDKIKX0DER";
export const ORDERS_REPORT = "GET_FLAT_FILE_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL";
const MAX_TRIES = 5;

export interface SpApiCreds {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export function spApiCreds(env: Record<string, string | undefined> = process.env): SpApiCreds | null {
  const clientId = env.AMAZON_SP_CLIENT_ID?.trim();
  const clientSecret = env.AMAZON_SP_CLIENT_SECRET?.trim();
  const refreshToken = env.AMAZON_SP_REFRESH_TOKEN?.trim();
  return clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null;
}

export class SpApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export type ReportStatus = "IN_QUEUE" | "IN_PROGRESS" | "DONE" | "CANCELLED" | "FATAL";

export interface Money {
  CurrencyAmount?: number;
  CurrencyCode?: string;
}
export interface ChargeComponent {
  ChargeType?: string;
  ChargeAmount?: Money;
}
export interface FeeComponent {
  FeeType?: string;
  FeeAmount?: Money;
}
export interface ShipmentItem {
  SellerSKU?: string;
  QuantityShipped?: number;
  ItemChargeList?: ChargeComponent[];
  ItemChargeAdjustmentList?: ChargeComponent[];
  ItemFeeList?: FeeComponent[];
  ItemFeeAdjustmentList?: FeeComponent[];
  PromotionList?: { PromotionType?: string; PromotionAmount?: Money }[];
  PromotionAdjustmentList?: { PromotionType?: string; PromotionAmount?: Money }[];
  ItemTaxWithheldList?: { TaxesWithheld?: ChargeComponent[] }[];
}
export interface ShipmentEvent {
  AmazonOrderId?: string;
  PostedDate?: string;
  ShipmentItemList?: ShipmentItem[];
  ShipmentItemAdjustmentList?: ShipmentItem[];
}
export interface FinancialEvents {
  ShipmentEventList?: ShipmentEvent[];
  RefundEventList?: ShipmentEvent[];
  GuaranteeClaimEventList?: ShipmentEvent[];
  ChargebackEventList?: ShipmentEvent[];
  ServiceFeeEventList?: { AmazonOrderId?: string; SellerSKU?: string; FeeReason?: string; FeeList?: FeeComponent[] }[];
  AdjustmentEventList?: { AdjustmentType?: string; PostedDate?: string; AdjustmentAmount?: Money; AdjustmentItemList?: { SellerSKU?: string; TotalAmount?: Money }[] }[];
  ProductAdsPaymentEventList?: { postedDate?: string; transactionType?: string; transactionValue?: Money }[];
}

export class SpApiClient {
  requests = 0;
  private token: { value: string; expires: number } | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => Date;

  constructor(
    private readonly creds: SpApiCreds,
    opts: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => Date } = {},
  ) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? (() => new Date());
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expires > this.now().getTime() + 60_000) return this.token.value;
    this.requests++;
    const res = await this.fetchImpl(LWA_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: this.creds.refreshToken,
        client_id: this.creds.clientId,
        client_secret: this.creds.clientSecret,
      }).toString(),
      cache: "no-store",
    });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
    if (!res.ok || !json.access_token) {
      throw new SpApiError(`Amazon sign-in failed (HTTP ${res.status}${json.error ? `, ${json.error}` : ""}${json.error_description ? `: ${json.error_description}` : ""}). Check the Amazon credentials in Vercel.`, res.status);
    }
    this.token = { value: json.access_token, expires: this.now().getTime() + (json.expires_in ?? 3600) * 1000 };
    return json.access_token;
  }

  /** One SP-API call; retries throttling (429) and server errors with backoff. */
  async call<T>(method: "GET" | "POST", path: string, opts: { query?: Record<string, string>; body?: unknown } = {}): Promise<T> {
    const url = new URL(path, SPAPI_BASE);
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
    for (let attempt = 1; ; attempt++) {
      this.requests++;
      const res = await this.fetchImpl(url, {
        method,
        headers: { "x-amz-access-token": await this.accessToken(), "Content-Type": "application/json", accept: "application/json" },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        cache: "no-store",
      });
      if ((res.status === 429 || res.status >= 500) && attempt < MAX_TRIES) {
        await this.sleep(2000 * 2 ** (attempt - 1));
        continue;
      }
      if (res.status === 401 || res.status === 403) this.token = null;
      if (!res.ok) {
        const text = (await res.text().catch(() => "")).slice(0, 300);
        throw new SpApiError(`Amazon ${method} ${url.pathname} failed (HTTP ${res.status})${text ? `: ${text}` : ""}`, res.status);
      }
      return (await res.json()) as T;
    }
  }

  async createReport(reportType: string, from: Date, to: Date): Promise<string> {
    const r = await this.call<{ reportId: string }>("POST", "/reports/2021-06-30/reports", {
      body: { reportType, marketplaceIds: [US_MARKETPLACE], dataStartTime: from.toISOString(), dataEndTime: to.toISOString() },
    });
    return r.reportId;
  }

  getReport(reportId: string) {
    return this.call<{ reportId: string; processingStatus: ReportStatus; reportDocumentId?: string }>("GET", `/reports/2021-06-30/reports/${encodeURIComponent(reportId)}`);
  }

  /** The report's text (tab-separated), unzipped when Amazon compressed it. */
  async reportText(reportDocumentId: string): Promise<string> {
    const doc = await this.call<{ url: string; compressionAlgorithm?: string }>("GET", `/reports/2021-06-30/documents/${encodeURIComponent(reportDocumentId)}`);
    this.requests++;
    const res = await this.fetchImpl(doc.url, { cache: "no-store" });
    if (!res.ok) throw new SpApiError(`Amazon report download failed (HTTP ${res.status})`, res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    const raw = doc.compressionAlgorithm === "GZIP" ? gunzipSync(buf) : buf;
    // Amazon's US flat files are UTF-8 or Windows-1252; latin1 keeps every byte readable.
    const utf8 = raw.toString("utf8");
    return utf8.includes("�") ? raw.toString("latin1") : utf8;
  }

  /** One page of financial events posted in [after, before). */
  listFinancialEvents(after: Date, before: Date, nextToken?: string) {
    return this.call<{ payload?: { NextToken?: string; FinancialEvents?: FinancialEvents } }>("GET", "/finances/v0/financialEvents", {
      query: nextToken
        ? { NextToken: nextToken }
        : { PostedAfter: after.toISOString(), PostedBefore: before.toISOString(), MaxResultsPerPage: "100" },
    });
  }
}
