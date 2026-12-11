import Link from "next/link";
import { requireViewer } from "@/lib/access";
import { todayCentral } from "@/lib/metrics/filters";
import {
  amazonFeeTypes,
  amazonMonthly,
  amazonSkus,
  amazonStatus,
  amazonTotals,
  fbaOrders,
  RANGES,
  rangeBounds,
  veeqoShipped,
  veeqoStores,
  type AmazonRange,
} from "@/lib/amazon/queries";
import { spApiCreds } from "@/lib/amazon/spapi";
import { veeqoKey } from "@/lib/amazon/veeqo";
import { trackingUrl } from "@/lib/shipments/track17";
import { AmazonMonthlyChart } from "@/components/amazon/monthly-chart";
import { money, money0, qty } from "@/components/format";

export const dynamic = "force-dynamic";

/** The Veeqo store the shipments table opens on. */
const DEFAULT_STORE = "Remedium FBM";

type Params = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const central = (d: Date, withTime = true) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}) }).format(d);
const ymdLabel = (d: Date | null) => (d ? new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric" }).format(d) : "not yet");

function Stat({ label, value, note, bad }: { label: string; value: string; note?: string; bad?: boolean }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <p className="text-sm text-secondary">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular ${bad ? "text-[var(--delta-bad)]" : ""}`}>{value}</p>
      {note && <p className="mt-1 text-xs text-muted">{note}</p>}
    </div>
  );
}

function Card({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-surface p-4">
      <div>
        <h2 className="font-semibold">{title}</h2>
        {subtitle && <p className="text-sm text-secondary">{subtitle}</p>}
      </div>
      {children}
    </section>
  );
}

const th = "px-2 py-1.5 font-medium";
const thr = "px-2 py-1.5 text-right font-medium";
const td = "px-2 py-1.5 align-top";
const tdr = "px-2 py-1.5 text-right align-top tabular";

export default async function AmazonPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireViewer();
  const params = await searchParams;
  const range: AmazonRange = RANGES.some((r) => r.key === first(params.range)) ? (first(params.range) as AmazonRange) : "90d";
  const { from, to } = rangeBounds(range, todayCentral());
  // Shipments open on the Remedium FBM store; ?store=all shows every store.
  const storeParam = first(params.store)?.trim();
  const store = storeParam === "all" ? null : storeParam || DEFAULT_STORE;
  // Links keep the other filter: the range keeps the store, a store keeps the range.
  const href = (p: { range?: AmazonRange; store?: string | null }) => {
    const q = new URLSearchParams();
    const r = p.range ?? range;
    const st = p.store === undefined ? store : p.store;
    if (r !== "90d") q.set("range", r);
    if (st === null) q.set("store", "all");
    else if (st !== DEFAULT_STORE) q.set("store", st);
    const qs = q.toString();
    return qs ? `/amazon?${qs}` : "/amazon";
  };
  const amazonSet = !!spApiCreds();
  const veeqoSet = !!veeqoKey();

  const [totals, months, skus, fees, shipped, fba, status, stores] = await Promise.all([
    amazonTotals(from, to),
    amazonMonthly(from, to),
    amazonSkus(from, to),
    amazonFeeTypes(from, to),
    veeqoShipped(from, to, store),
    fbaOrders(from, to),
    amazonStatus(),
    veeqoStores(from, to),
  ]);
  const feePct = totals.grossSales > 0 ? Math.round((-totals.fees / totals.grossSales) * 1000) / 10 : null;

  return (
    <main className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Amazon</h1>
          <p className="text-sm text-secondary">
            Seller Central sales, fees and payouts, and shipments from Veeqo. Updated every hour
            {status.lastOk?.finishedAt ? ` (last update ${central(status.lastOk.finishedAt)})` : ""}.
          </p>
        </div>
        <nav className="flex flex-wrap gap-1 text-sm" aria-label="Date range">
          {RANGES.map((r) => (
            <Link
              key={r.key}
              href={href({ range: r.key })}
              aria-current={r.key === range ? "page" : undefined}
              className={`rounded-md border px-2.5 py-1 ${r.key === range ? "border-current/40 bg-foreground/5 font-medium" : "border-line hover:bg-foreground/5"}`}
            >
              {r.label}
            </Link>
          ))}
        </nav>
      </header>

      {(!amazonSet || !veeqoSet) && (
        <p role="alert" className="rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-sm">
          {!amazonSet && "Amazon Seller Central isn't connected yet (AMAZON_SP_CLIENT_ID, AMAZON_SP_CLIENT_SECRET and AMAZON_SP_REFRESH_TOKEN in Vercel). "}
          {!veeqoSet && "Veeqo isn't connected yet (VEEQO_API_KEY in Vercel). "}
          An admin adds these in Vercel; the tab fills in at the next hourly update.
        </p>
      )}
      {amazonSet && (
        <p className="text-xs text-muted">
          Orders read up to {ymdLabel(status.orders)}; fees and payouts up to {ymdLabel(status.finances)}. The first load works back to the start date a little each hour.
          {status.lastRun?.status === "failed" && status.lastRun.error ? ` Last update had a problem: ${status.lastRun.error}` : ""}
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <Stat label="Orders" value={qty(totals.orders)} note="Not counting cancelled" />
        <Stat label="Units sold" value={qty(totals.units)} note={totals.units ? `${Math.round((totals.fbaUnits / totals.units) * 100)}% shipped by Amazon (FBA)` : undefined} />
        <Stat label="Order revenue" value={money0(totals.revenue)} note="Item prices, by order date" />
        <Stat label="Amazon fees" value={money0(totals.fees)} note={feePct !== null ? `${feePct}% of product sales` : "Referral, FBA and other fees"} bad={totals.fees < 0} />
        <Stat label="Refunds" value={money0(totals.refunds)} bad={totals.refunds < 0} />
        <Stat label="Net proceeds" value={money0(totals.net)} note="What Amazon pays out, by posted date" />
      </div>

      <Card title="By month" subtitle="Order revenue counts orders by the date they were placed; net proceeds count money by the date Amazon posted it.">
        <AmazonMonthlyChart months={months} />
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card title="By SKU" subtitle={`${skus.length} SKU${skus.length === 1 ? "" : "s"} · fees, refunds and net proceeds as Amazon posted them in this range`}>
            {skus.length === 0 ? (
              <p className="text-sm text-secondary">No Amazon sales in this range yet.</p>
            ) : (
              <div className="max-h-[32rem] overflow-auto">
                <table className="w-full min-w-[48rem] text-left text-sm">
                  <thead className="sticky top-0 bg-surface text-secondary">
                    <tr className="border-b border-line">
                      <th className={th}>SKU</th>
                      <th className={thr}>Orders</th>
                      <th className={thr}>Units</th>
                      <th className={thr}>FBA units</th>
                      <th className={thr}>Order revenue</th>
                      <th className={thr}>Fees</th>
                      <th className={thr}>Refunds</th>
                      <th className={thr}>Net proceeds</th>
                    </tr>
                  </thead>
                  <tbody>
                    {skus.map((s) => (
                      <tr key={s.sku} className="border-b border-line last:border-0">
                        <td className={td}>
                          <span className="font-medium">{s.sku}</span>
                          {s.productName && <p className="line-clamp-1 max-w-[18rem] text-xs text-muted">{s.productName}</p>}
                        </td>
                        <td className={tdr}>{qty(s.orders)}</td>
                        <td className={tdr}>{qty(s.units)}</td>
                        <td className={tdr}>{qty(s.fbaUnits)}</td>
                        <td className={tdr}>{money(s.revenue)}</td>
                        <td className={tdr}>{money(s.fees)}</td>
                        <td className={tdr}>{money(s.refunds)}</td>
                        <td className={`${tdr} font-medium`}>{money(s.net)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
        <Card title="Amazon fees by type" subtitle="As posted in this range (refunded fees net off)">
          {fees.length === 0 ? (
            <p className="text-sm text-secondary">No fees posted in this range yet.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <tbody>
                {fees.map((f) => (
                  <tr key={f.type} className="border-b border-line last:border-0">
                    <td className={td}>{f.type.replace(/([a-z])([A-Z])/g, "$1 $2")}</td>
                    <td className={tdr}>{money(f.amount)}</td>
                  </tr>
                ))}
                <tr>
                  <td className={`${td} font-semibold`}>Total</td>
                  <td className={`${tdr} font-semibold`}>{money(totals.fees)}</td>
                </tr>
              </tbody>
            </table>
          )}
        </Card>
      </div>

      <Card
        title="Shipped by Remedium"
        subtitle={`${qty(shipped.total)} shipment${shipped.total === 1 ? "" : "s"} from Veeqo in this range${store ? ` from ${store}` : ""}${shipped.total > shipped.rows.length ? `, newest ${shipped.rows.length} shown` : ""}`}
      >
        {stores.length > 0 && (
          <nav className="flex flex-wrap items-center gap-1 text-sm" aria-label="Store">
            <span className="mr-1 text-secondary">Store</span>
            {[
              { store: null as string | null, shipments: stores.reduce((t, x) => t + x.shipments, 0) },
              ...(store && !stores.some((x) => x.store === store) ? [{ store, shipments: 0 }] : []),
              ...stores,
            ].map((x) => {
              const on = x.store === store;
              return (
                <Link
                  key={x.store ?? "(all)"}
                  href={href({ store: x.store })}
                  aria-current={on ? "page" : undefined}
                  scroll={false}
                  className={`rounded-md border px-2.5 py-1 ${on ? "border-current/40 bg-foreground/5 font-medium" : "border-line hover:bg-foreground/5"}`}
                >
                  {x.store ?? "All stores"} <span className="text-muted tabular">{qty(x.shipments)}</span>
                </Link>
              );
            })}
          </nav>
        )}
        {shipped.rows.length === 0 ? (
          <p className="text-sm text-secondary">{veeqoSet ? `No Veeqo shipments in this range${store ? ` from ${store}` : ""} yet.` : "Connect Veeqo to see shipments."}</p>
        ) : (
          <div className="max-h-[32rem] overflow-auto">
            <table className="w-full min-w-[64rem] text-left text-sm">
              <thead className="sticky top-0 bg-surface text-secondary">
                <tr className="border-b border-line">
                  <th className={th}>Shipped</th>
                  <th className={th}>Order</th>
                  <th className={th}>Store</th>
                  <th className={th}>Ship to</th>
                  <th className={th}>SKUs</th>
                  <th className={thr}>Units</th>
                  <th className={th}>Carrier</th>
                  <th className={th}>Tracking</th>
                </tr>
              </thead>
              <tbody>
                {shipped.rows.map((r, i) => (
                  <tr key={`${r.orderNumber}-${r.trackingNumber}-${i}`} className="border-b border-line last:border-0">
                    <td className={`${td} whitespace-nowrap`}>{r.shippedAt ? central(r.shippedAt) : "—"}</td>
                    <td className={`${td} whitespace-nowrap font-mono text-xs`}>{r.orderNumber ?? "—"}</td>
                    <td className={td}>{r.channel ?? "—"}</td>
                    <td className={`${td} max-w-[18rem]`}>
                      {r.shipToName ?? (r.shipToAddress || r.shipTo ? null : "—")}
                      {(r.shipToAddress || r.shipTo) && <p className={r.shipToName ? "text-xs text-muted" : ""}>{r.shipToAddress ?? r.shipTo}</p>}
                    </td>
                    <td className={`${td} text-xs`}>{r.skus ?? "—"}</td>
                    <td className={tdr}>{qty(r.units)}</td>
                    <td className={td}>
                      {r.carrier ?? "—"}
                      {r.service && <p className="text-xs text-muted">{r.service}</p>}
                    </td>
                    <td className={`${td} whitespace-nowrap font-mono text-xs`}>
                      {r.trackingNumber ? (
                        <a href={r.trackingUrl ?? trackingUrl(r.trackingNumber)} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                          {r.trackingNumber}
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card
        title="Fulfilled by Amazon (FBA)"
        subtitle={`${qty(fba.total)} order${fba.total === 1 ? "" : "s"} in this range${fba.total > fba.rows.length ? `, newest ${fba.rows.length} shown` : ""}. Amazon ships these; it doesn't share their tracking numbers.`}
      >
        {fba.rows.length === 0 ? (
          <p className="text-sm text-secondary">{amazonSet ? "No FBA orders in this range yet." : "Connect Amazon to see FBA orders."}</p>
        ) : (
          <div className="max-h-[24rem] overflow-auto">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <thead className="sticky top-0 bg-surface text-secondary">
                <tr className="border-b border-line">
                  <th className={th}>Ordered</th>
                  <th className={th}>Order</th>
                  <th className={th}>Status</th>
                  <th className={th}>Ship to</th>
                  <th className={th}>SKUs</th>
                  <th className={thr}>Units</th>
                </tr>
              </thead>
              <tbody>
                {fba.rows.map((r) => (
                  <tr key={r.orderId} className="border-b border-line last:border-0">
                    <td className={`${td} whitespace-nowrap`}>{central(r.purchaseDate)}</td>
                    <td className={`${td} whitespace-nowrap font-mono text-xs`}>{r.orderId}</td>
                    <td className={td}>{r.status}</td>
                    <td className={td}>{r.shipTo ?? "—"}</td>
                    <td className={`${td} text-xs`}>{r.skus}</td>
                    <td className={tdr}>{qty(r.units)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </main>
  );
}
