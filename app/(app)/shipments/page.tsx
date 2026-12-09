import Link from "next/link";
import { requireViewer } from "@/lib/access";
import { prisma } from "@/lib/db";
import { todayCentral } from "@/lib/metrics/filters";
import { shipmentRows, STATE_LABEL, type ShipmentRow, type ShipmentState } from "@/lib/shipments/queries";
import { SHIPMENT_LOOKBACK_DAYS } from "@/lib/shipments/sync";
import { track17Key, trackingUrl } from "@/lib/shipments/track17";
import { dayLabel } from "@/components/format";

export const dynamic = "force-dynamic";

type Params = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
type Show = "open" | "delivered" | "all";
const SHOWS: { key: Show; label: string }[] = [
  { key: "open", label: "Not delivered" },
  { key: "delivered", label: "Delivered" },
  { key: "all", label: "All" },
];

function Stat({ label, value, note, alert }: { label: string; value: string; note?: string; alert?: boolean }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <p className="text-sm text-secondary">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular ${alert ? "text-[var(--delta-bad)]" : ""}`}>{value}</p>
      {note && <p className="mt-1 text-xs text-muted">{note}</p>}
    </div>
  );
}

const th = "px-2 py-1.5 font-medium";
const td = "px-2 py-1.5 align-top";
const STATE_CLASS: Record<ShipmentState, string> = {
  problem: "font-semibold text-[var(--delta-bad)]",
  late: "font-semibold text-[var(--delta-bad)]",
  out: "font-semibold text-[var(--delta-good)]",
  transit: "",
  pending: "text-muted",
  delivered: "text-[var(--delta-good)]",
};

const central = (d: Date, withTime = true) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}) }).format(d);

function eta(r: ShipmentRow): string {
  if (r.state === "delivered") return r.deliveredAt ? `Delivered ${central(r.deliveredAt)}` : "Delivered";
  if (!r.etaFrom) return "—";
  return r.etaTo && r.etaTo !== r.etaFrom ? `${dayLabel(r.etaFrom)} – ${dayLabel(r.etaTo)}` : dayLabel(r.etaFrom);
}

export default async function ShipmentsPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireViewer();
  const params = await searchParams;
  const show: Show = SHOWS.some((s) => s.key === first(params.show)) ? (first(params.show) as Show) : "open";
  const today = todayCentral();
  const [all, lastRun] = await Promise.all([
    shipmentRows(today),
    prisma.shipmentSyncRun.findFirst({ where: { status: "succeeded" }, orderBy: { startedAt: "desc" }, select: { finishedAt: true } }),
  ]);
  const keySet = !!track17Key();
  const open = all.filter((r) => r.state !== "delivered");
  const weekAgo = Date.now() - 7 * 86_400_000;
  const deliveredWeek = all.filter((r) => r.deliveredAt && r.deliveredAt.getTime() >= weekAgo).length;
  const rows = show === "open" ? open : show === "delivered" ? all.filter((r) => r.state === "delivered") : all;
  const count = (s: ShipmentState) => all.filter((r) => r.state === s).length;

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6">
      <header>
        <h1 className="text-2xl font-semibold">Shipments</h1>
        <p className="text-sm text-secondary">
          Tracking numbers from QuickBooks invoices dated in the last {SHIPMENT_LOOKBACK_DAYS} days, with the carrier&apos;s status and estimated delivery date
          from 17TRACK. Updated every hour{lastRun?.finishedAt ? ` (last update ${central(lastRun.finishedAt)})` : ""}.
        </p>
      </header>

      {!keySet && (
        <p role="alert" className="rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-sm">
          The 17TRACK API key isn&apos;t set yet, so tracking numbers are listed without status or delivery dates. An admin adds it in Vercel as TRACK17_API_KEY.
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Not delivered" value={open.length.toLocaleString("en-US")} note={`${count("transit")} in transit, ${count("pending")} waiting for the carrier`} />
        <Stat label="Out for delivery" value={count("out").toLocaleString("en-US")} note="Out for delivery or ready for pickup" />
        <Stat
          label="Late or exceptions"
          value={(count("late") + count("problem")).toLocaleString("en-US")}
          note={`${count("late")} past the estimated date, ${count("problem")} with a carrier exception`}
          alert={count("late") + count("problem") > 0}
        />
        <Stat label="Delivered in the last 7 days" value={deliveredWeek.toLocaleString("en-US")} />
      </div>

      <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">
            {rows.length} tracking number{rows.length === 1 ? "" : "s"}
          </h2>
          <nav className="flex gap-1 text-sm" aria-label="Show">
            {SHOWS.map((s) => (
              <Link
                key={s.key}
                href={s.key === "open" ? "/shipments" : `/shipments?show=${s.key}`}
                aria-current={s.key === show ? "page" : undefined}
                className={`rounded-md border px-2.5 py-1 ${s.key === show ? "border-current/40 bg-foreground/5 font-medium" : "border-line hover:bg-foreground/5"}`}
              >
                {s.label}
              </Link>
            ))}
          </nav>
        </div>
        {rows.length === 0 ? (
          <p className="text-sm text-secondary">
            {all.length === 0
              ? "No invoices with tracking numbers yet. Shipments refresh from QuickBooks every hour, or an admin can press Refresh shipments now on the admin page."
              : "Nothing here."}
          </p>
        ) : (
          <div className="max-h-[40rem] overflow-auto">
            <table className="w-full min-w-[64rem] text-left text-sm">
              <thead className="sticky top-0 bg-surface text-secondary">
                <tr className="border-b border-line">
                  <th className={th}>Invoice / PO#</th>
                  <th className={th}>Customer</th>
                  <th className={th}>Shipped</th>
                  <th className={th}>Tracking number</th>
                  <th className={th}>Status</th>
                  <th className={th}>Estimated delivery</th>
                  <th className={th}>Latest scan</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.invoiceQboId}-${r.trackingNumber}`} className="border-b border-line last:border-0">
                    <td className={`${td} whitespace-nowrap`}>
                      <a href={`https://app.qbo.intuit.com/app/invoice?txnId=${encodeURIComponent(r.invoiceQboId)}`} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">
                        {r.docNumber ?? r.invoiceQboId}
                      </a>
                      {r.customerPo && <p className="text-xs">PO {r.customerPo}</p>}
                      <p className="text-xs text-muted">{dayLabel(r.txnDate)}</p>
                    </td>
                    <td className={td}>{r.customerName ?? "—"}</td>
                    <td className={`${td} whitespace-nowrap`}>
                      {r.shipDate ? dayLabel(r.shipDate) : "—"}
                      {(r.carrier || r.shipVia) && <p className="text-xs text-muted">{r.carrier ?? r.shipVia}</p>}
                    </td>
                    <td className={`${td} whitespace-nowrap font-mono text-xs`}>
                      <a href={trackingUrl(r.trackingNumber)} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                        {r.trackingNumber}
                      </a>
                    </td>
                    <td className={td}>
                      <span className={STATE_CLASS[r.state]}>{r.state === "late" ? STATE_LABEL.late : r.statusLabel}</span>
                      {r.error && <p className="text-xs text-muted">{r.error}</p>}
                    </td>
                    <td className={`${td} whitespace-nowrap tabular ${r.state === "late" ? "text-[var(--delta-bad)]" : ""}`}>{eta(r)}</td>
                    <td className={`${td} text-xs`}>
                      {r.lastEvent ?? "—"}
                      {(r.lastLocation || r.lastEventAt) && (
                        <p className="text-muted">{[r.lastLocation, r.lastEventAt ? central(r.lastEventAt) : null].filter(Boolean).join(" · ")}</p>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
