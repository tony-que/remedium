import Link from "next/link";
import { requireViewer } from "@/lib/access";
import { todayCentral } from "@/lib/metrics/filters";
import { hcaImplementation, IMPLEMENTED_AT, MIN_DAYS, PARTIAL_AT, STATUS_LABEL, totalOf, type HcaCell, type HcaStatus, type HcaTotal } from "@/lib/hca/implementation";
import { dayLabel } from "@/components/format";

export const dynamic = "force-dynamic";

type Params = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const n0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const pctText = (p: number | null) => (p === null ? "—" : `${Math.round(p * 100)}%`);

const CELL: Record<HcaStatus, string> = {
  implemented: "bg-[color-mix(in_srgb,var(--delta-good)_22%,transparent)] text-[var(--delta-good)] font-semibold",
  partial: "bg-[var(--warn-bg)]",
  not_started: "bg-[color-mix(in_srgb,var(--delta-bad)_12%,transparent)] text-[var(--delta-bad)]",
  not_linked: "bg-foreground/5 text-muted",
};
const BADGE: Record<HcaStatus, string> = {
  implemented: "text-[var(--delta-good)]",
  partial: "",
  not_started: "text-[var(--delta-bad)]",
  not_linked: "text-muted",
};

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <p className="text-sm text-secondary">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular">{value}</p>
      {note && <p className="mt-1 text-xs text-muted">{note}</p>}
    </div>
  );
}

function Card({ title, subtitle, id, children }: { title: string; subtitle?: string; id?: string; children: React.ReactNode }) {
  return (
    <section id={id} className="flex min-w-0 scroll-mt-4 flex-col gap-3 rounded-lg border border-line bg-surface p-4">
      <div>
        <h2 className="font-semibold">{title}</h2>
        {subtitle && <p className="text-sm text-secondary">{subtitle}</p>}
      </div>
      {children}
    </section>
  );
}

const title = (c: HcaCell) =>
  `${c.location} · ${c.sku}\nHCA annual usage: ${n0.format(c.expected)} eaches\n` +
  (c.goLive ? `First order ${c.goLive}; ${n0.format(c.eachesSinceGoLive)} eaches since, ${n0.format(c.annualized)} a year` : "No orders yet") +
  (c.missingConversion ? "\nSome sales have no eaches conversion" : "");

const totalTitle = (label: string, t: HcaTotal) =>
  t.status === "not_linked"
    ? `${label}\nNot linked to a QuickBooks customer`
    : `${label}\n${n0.format(t.captured)} of ${n0.format(t.expected)} eaches a year (each SKU counted up to 100%)`;

/** `edge`: a cell of the Total column, set off by a line on its left. */
function TotalCell({ label, t, strong, edge }: { label: string; t: HcaTotal; strong?: boolean; edge?: boolean }) {
  return (
    <td
      title={totalTitle(label, t)}
      className={`rounded px-1.5 py-1 tabular ${CELL[t.status]} ${strong ? "font-bold" : "font-semibold"} ${edge ? "border-l-2 border-line" : ""}`}
    >
      {t.status === "not_linked" ? "·" : pctText(t.pct ?? 0)}
    </td>
  );
}

export default async function HcaPage({ searchParams }: { searchParams: Promise<Params> }) {
  const { role } = await requireViewer();
  const params = await searchParams;
  const today = todayCentral();
  const { cells, locations, skus } = await hcaImplementation(today);
  const loc = first(params.location) ?? null;
  const status = (first(params.status) as HcaStatus | undefined) ?? null;
  const cellOf = new Map(cells.map((c) => [`${c.location}|${c.sku}`, c]));

  const linkedCells = cells.filter((c) => c.status !== "not_linked");
  const count = (s: HcaStatus) => cells.filter((c) => c.status === s).length;
  const expected = linkedCells.reduce((t, c) => t + c.expected, 0);
  const captured = linkedCells.reduce((t, c) => t + Math.min(c.annualized, c.expected), 0);
  const allExpected = cells.reduce((t, c) => t + c.expected, 0);
  const unlinked = locations.filter((l) => l.customers.length === 0);
  const missingConv = [...new Set(cells.filter((c) => c.missingConversion).map((c) => c.sku))];
  const detail = cells
    .filter((c) => (!loc || c.location === loc) && (!status || c.status === status))
    .sort((a, b) => a.location.localeCompare(b.location) || b.expected - a.expected);
  const q = (p: { location?: string | null; status?: string | null }) => {
    const u = new URLSearchParams();
    if (p.location) u.set("location", p.location);
    if (p.status) u.set("status", p.status);
    const s = u.toString();
    return `/hca${s ? `?${s}` : ""}#detail`;
  };

  return (
    <main className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6">
      <header>
        <h1 className="text-2xl font-semibold">HCA Implementation</h1>
        <p className="text-sm text-secondary">
          Each HCA location&apos;s purchases of each SKU since its first order, annualized, against HCA&apos;s annual usage (eaches). Implemented at{" "}
          {Math.round(IMPLEMENTED_AT * 100)}% or more, partial from {Math.round(PARTIAL_AT * 100)}%. As of {dayLabel(today, true)}.
        </p>
      </header>

      {cells.length === 0 && <p className="text-sm text-secondary">No HCA usage file loaded yet. An admin can upload it on the admin page.</p>}

      {unlinked.length > 0 && (
        <p role="alert" className="rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-sm">
          {unlinked.length} of {locations.length} HCA locations aren&apos;t linked to a QuickBooks customer yet, so their sales can&apos;t be counted:{" "}
          {unlinked.map((l) => l.name).join(", ")}.{" "}
          {role === "admin" ? (
            <Link href="/admin#hca-heading" className="underline underline-offset-4">
              Link them on the admin page.
            </Link>
          ) : (
            "An admin can link them on the admin page."
          )}
        </p>
      )}
      {missingConv.length > 0 && (
        <p className="rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-sm">
          Some sales of {missingConv.join(", ")} have no eaches conversion, so they count as 0 eaches. Add the conversion on the admin page.
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Implemented" value={`${count("implemented")} of ${cells.length}`} note="Location–SKU pairs at 80%+ of HCA usage" />
        <Stat label="Partial" value={String(count("partial"))} note="20–80% of HCA usage" />
        <Stat label="Not started" value={String(count("not_started") + count("not_linked"))} note={count("not_linked") ? `incl. ${count("not_linked")} at unlinked locations` : "Under 20% or no orders yet"} />
        <Stat
          label="HCA usage captured"
          value={expected > 0 ? pctText(captured / expected) : "—"}
          note={`${n0.format(captured)} of ${n0.format(expected)} eaches a year at linked locations${allExpected > expected ? ` (${n0.format(allExpected)} in all)` : ""}`}
        />
      </div>

      <Card title="By location and SKU" subtitle="Annualized purchases as a % of HCA's annual usage · hover a cell for detail · click a location to list its SKUs">
        <div className="max-h-[40rem] overflow-auto">
          <table className="w-full min-w-[64rem] border-separate border-spacing-0.5 text-center text-xs">
            <thead className="sticky top-0 z-10 bg-surface text-secondary">
              <tr>
                <th className="px-2 py-1.5 text-left font-medium">Location</th>
                {skus.map((s) => (
                  <th key={s} className="px-1 py-1.5 font-medium [writing-mode:vertical-rl] rotate-180">
                    {s}
                  </th>
                ))}
                <th className="border-l-2 border-line px-1.5 py-1.5 font-semibold text-foreground [writing-mode:vertical-rl] rotate-180">Total</th>
              </tr>
            </thead>
            <tbody>
              {locations.map((l) => (
                <tr key={l.name}>
                  <td className="whitespace-nowrap px-2 py-1 text-left text-sm">
                    <Link href={q({ location: l.name })} className="underline-offset-4 hover:underline">
                      {l.name}
                    </Link>
                    {l.customers.length === 0 && <span className="ml-1 text-xs text-muted">(not linked)</span>}
                  </td>
                  {skus.map((s) => {
                    const c = cellOf.get(`${l.name}|${s}`);
                    if (!c) return <td key={s} className="px-1 py-1 text-muted" />;
                    return (
                      <td key={s} title={title(c)} className={`rounded px-1 py-1 tabular ${CELL[c.status]}`}>
                        {c.status === "not_linked" ? "·" : c.goLive ? pctText(c.pct) : "0%"}
                      </td>
                    );
                  })}
                  <TotalCell label={`${l.name}, all SKUs`} t={totalOf(cells.filter((c) => c.location === l.name))} edge />
                </tr>
              ))}
            </tbody>
            <tfoot className="sticky bottom-0 z-10 bg-surface">
              <tr>
                <td className="whitespace-nowrap border-t-2 border-line px-2 py-1 text-left text-sm font-semibold">Total</td>
                {skus.map((s) => (
                  <TotalCell key={s} label={`${s}, all locations`} t={totalOf(cells.filter((c) => c.sku === s))} />
                ))}
                <TotalCell label="All HCA locations" t={totalOf(cells)} strong edge />
              </tr>
            </tfoot>
          </table>
        </div>
        <div className="flex flex-wrap gap-3 text-xs text-secondary">
          {(["implemented", "partial", "not_started", "not_linked"] as HcaStatus[]).map((s) => (
            <Link key={s} href={q({ status: s })} className="flex items-center gap-1.5 hover:underline">
              <span className={`inline-block h-3 w-5 rounded ${CELL[s]}`} /> {STATUS_LABEL[s]} ({count(s)})
            </Link>
          ))}
          <span>Blank: not in HCA&apos;s usage for that location.</span>
          <span>Totals: purchases ÷ HCA usage over the row or column, each SKU counted up to 100%.</span>
        </div>
      </Card>

      <Card
        id="detail"
        title={loc ? `Detail: ${loc}` : status ? `Detail: ${STATUS_LABEL[status]}` : "Detail"}
        subtitle={`${detail.length} location–SKU pair${detail.length === 1 ? "" : "s"}${loc && locations.find((l) => l.name === loc)?.customers.length ? ` · customers: ${locations.find((l) => l.name === loc)!.customers.map((c) => c.name).join(", ")}` : ""}`}
      >
        {(loc || status) && (
          <p className="text-sm">
            <Link href="/hca#detail" className="underline underline-offset-4">
              Show all
            </Link>
          </p>
        )}
        <div className="max-h-[36rem] overflow-auto">
          <table className="w-full min-w-[60rem] text-left text-sm">
            <thead className="sticky top-0 bg-surface text-secondary">
              <tr className="border-b border-line">
                <th className="px-2 py-1.5 font-medium">Location</th>
                <th className="px-2 py-1.5 font-medium">SKU</th>
                <th className="px-2 py-1.5 text-right font-medium">HCA annual usage</th>
                <th className="px-2 py-1.5 font-medium">First order</th>
                <th className="px-2 py-1.5 text-right font-medium">Eaches since</th>
                <th className="px-2 py-1.5 text-right font-medium">Annualized</th>
                <th className="px-2 py-1.5 text-right font-medium">% of usage</th>
                <th className="px-2 py-1.5 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {detail.map((c) => (
                <tr key={`${c.location}|${c.sku}`} className="border-b border-line last:border-0">
                  <td className="px-2 py-1.5">
                    {c.location}
                    <span className="block text-xs text-muted">{c.divisions.join(", ")}</span>
                  </td>
                  <td className="px-2 py-1.5 font-medium">{c.sku}</td>
                  <td className="px-2 py-1.5 text-right tabular">{n0.format(c.expected)}</td>
                  <td className="whitespace-nowrap px-2 py-1.5">{c.goLive ? dayLabel(c.goLive, true) : "—"}</td>
                  <td className="px-2 py-1.5 text-right tabular">{c.goLive ? n0.format(c.eachesSinceGoLive) : "—"}</td>
                  <td className="px-2 py-1.5 text-right tabular">{c.goLive ? n0.format(c.annualized) : "—"}</td>
                  <td className="px-2 py-1.5 text-right font-semibold tabular">{c.status === "not_linked" ? "—" : pctText(c.goLive ? c.pct : 0)}</td>
                  <td className={`px-2 py-1.5 ${BADGE[c.status]}`}>
                    {STATUS_LABEL[c.status]}
                    {c.missingConversion && <span className="block text-xs text-muted">missing eaches conversion</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <details className="rounded-lg border border-line bg-surface p-4 text-sm">
        <summary className="cursor-pointer font-semibold">How these numbers are worked out</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-secondary">
          <li>HCA annual usage: from HCA&apos;s file, in eaches, added up over its rows for each location and SKU (one row per division and per competitor item replaced).</li>
          <li>
            Purchases: QuickBooks invoices less credit memos to the customers linked to each location (admin page), converted to eaches with the eaches
            conversion table.
          </li>
          <li>
            Annualized: eaches bought since the location&apos;s first order of that SKU, × 365 ÷ the days since then. Fewer than {MIN_DAYS} days count as {MIN_DAYS}, so a
            first stocking order doesn&apos;t look like a full year&apos;s rate.
          </li>
          <li>
            Implemented: annualized purchases at {Math.round(IMPLEMENTED_AT * 100)}% or more of HCA&apos;s usage. Partial: {Math.round(PARTIAL_AT * 100)}–{Math.round(IMPLEMENTED_AT * 100)}%. Not started: under{" "}
            {Math.round(PARTIAL_AT * 100)}% or no orders. HCA usage captured, and the Total row and column, count each pair up to 100%, so buying extra of one SKU doesn&apos;t
            hide another that isn&apos;t bought. Totals leave out locations not linked to a customer.
          </li>
        </ul>
      </details>
    </main>
  );
}
