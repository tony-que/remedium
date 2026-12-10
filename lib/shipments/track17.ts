// 17TRACK tracking API (v2.2): register tracking numbers, then read their
// status and the carrier's estimated delivery date. Authenticated with the
// "17token" header, read from TRACK17_API_KEY. At most 40 numbers per request.
// Registration uses 17TRACK quota, so each number is registered once.

export const TRACK17_BASE = "https://api.17track.net/track/v2.2";
export const TRACK17_BATCH = 40;
const MAX_TRIES = 4;
/** 17TRACK error codes this app reacts to. */
export const ALREADY_REGISTERED = -18019901;
export const NOT_REGISTERED = -18019902;

export function track17Key(env: Record<string, string | undefined> = process.env): string | null {
  const k = env.TRACK17_API_KEY?.trim();
  return k ? k : null;
}

/** 17TRACK's own tracking page for a number (works for every carrier). */
export const trackingUrl = (n: string) => `https://t.17track.net/en#nums=${encodeURIComponent(n)}`;

/**
 * The tracking numbers in an invoice's Tracking no. field. Several can be
 * separated by commas, semicolons, slashes or new lines; spaces inside one
 * number ("1Z 999 AA1 01 2345 6784") are dropped, unless every space-separated
 * part is long enough to be a number of its own. 17TRACK takes 5–50 letters and digits.
 */
export function splitTrackingNumbers(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const piece of raw.split(/[,;\n\r|/]+/)) {
    const parts = piece.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    const cands = parts.length > 1 && parts.every((p) => p.replace(/[^A-Za-z0-9]/g, "").length >= 10) ? parts : [parts.join("")];
    for (const c of cands) {
      const n = c.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
      if (n.length >= 5 && n.length <= 50 && /\d/.test(n) && !out.includes(n)) out.push(n);
    }
  }
  return out;
}

export interface Track17Event {
  time_iso?: string | null;
  time_utc?: string | null;
  description?: string | null;
  location?: string | null;
}

export interface Track17Info {
  latest_status?: { status?: string | null; sub_status?: string | null } | null;
  latest_event?: Track17Event | null;
  time_metrics?: { estimated_delivery_date?: { from?: string | null; to?: string | null } | null } | null;
  tracking?: { providers?: { provider?: { name?: string | null } | null }[] | null } | null;
}

export interface Track17Accepted {
  number: string;
  carrier?: number;
  track_info?: Track17Info | null;
}

export interface Track17Rejected {
  number: string;
  error?: { code?: number; message?: string } | null;
}

interface Track17Reply {
  code?: number;
  data?: { accepted?: Track17Accepted[] | null; rejected?: Track17Rejected[] | null; errors?: { code?: number; message?: string }[] | null } | null;
}

export class Track17Error extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface ParsedTrack {
  status: string | null;
  subStatus: string | null;
  carrier: string | null;
  etaFrom: string | null;
  etaTo: string | null;
  lastEvent: string | null;
  lastLocation: string | null;
  lastEventAt: Date | null;
  deliveredAt: Date | null;
}

const ymd = (s: string | null | undefined) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);
function when(s: string | null | undefined): Date | null {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** What the dashboard keeps from one number's track_info. Missing pieces come back null. */
export function parseTrackInfo(info: Track17Info | null | undefined): ParsedTrack {
  const status = info?.latest_status?.status || null;
  const ev = info?.latest_event ?? null;
  const lastEventAt = when(ev?.time_utc) ?? when(ev?.time_iso);
  const eta = info?.time_metrics?.estimated_delivery_date ?? null;
  const etaFrom = ymd(eta?.from) ?? ymd(eta?.to);
  const etaTo = ymd(eta?.to) ?? etaFrom;
  const carrier = info?.tracking?.providers?.find((p) => p?.provider?.name)?.provider?.name ?? null;
  return {
    status,
    subStatus: info?.latest_status?.sub_status || null,
    carrier,
    etaFrom,
    etaTo,
    lastEvent: ev?.description?.trim() || null,
    lastLocation: ev?.location?.trim() || null,
    lastEventAt,
    deliveredAt: status === "Delivered" ? lastEventAt : null,
  };
}

export class Track17Client {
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

  private async post(path: string, body: unknown): Promise<{ accepted: Track17Accepted[]; rejected: Track17Rejected[] }> {
    for (let attempt = 1; ; attempt++) {
      this.requests++;
      const res = await this.fetchImpl(`${TRACK17_BASE}/${path}`, {
        method: "POST",
        headers: { "17token": this.key, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      });
      if ((res.status === 429 || res.status >= 500) && attempt < MAX_TRIES) {
        await this.sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      if (!res.ok) {
        const text = (await res.text().catch(() => "")).slice(0, 200);
        throw new Track17Error(`17TRACK ${path} failed (HTTP ${res.status})${text ? `: ${text}` : ""}`, res.status);
      }
      const json = (await res.json()) as Track17Reply;
      if (json.code !== undefined && json.code !== 0) {
        const msg = json.data?.errors?.map((e) => e.message).filter(Boolean).join("; ");
        throw new Track17Error(`17TRACK ${path} refused the request (code ${json.code})${msg ? `: ${msg}` : ""}`);
      }
      return { accepted: json.data?.accepted ?? [], rejected: json.data?.rejected ?? [] };
    }
  }

  /** Register numbers; `carrier` (a 17TRACK carrier ID) skips 17TRACK's own carrier detection. */
  register(items: Track17Number[]) {
    return this.post("register", items.map(withCarrier));
  }

  getTrackInfo(items: Track17Number[]) {
    return this.post("gettrackinfo", items.map(withCarrier));
  }

  /** Move registered numbers to another carrier (17TRACK guessed wrong). */
  changeCarrier(items: { number: string; from: number; to: number }[]) {
    return this.post(
      "changecarrier",
      items.map((i) => ({ number: i.number, carrier_old: i.from, carrier_new: i.to })),
    );
  }
}

export interface Track17Number {
  number: string;
  carrier?: number | null;
}

const withCarrier = (i: Track17Number) => (i.carrier ? { number: i.number, carrier: i.carrier } : { number: i.number });
