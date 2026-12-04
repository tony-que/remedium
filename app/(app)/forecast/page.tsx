import Link from "next/link";
import { requireViewer } from "@/lib/access";
import { PRODUCT_LINE_LABELS, PRODUCT_LINES, todayCentral, type ProductLine } from "@/lib/metrics/filters";
import { FORECAST_MONTHS, forecastMonths, HISTORY_MONTHS, skuForecast } from "@/lib/forecast/forecast";
import { money, monthLabel, qty } from "@/components/format";

export const dynamic = "force-dynamic";

type Params = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const segBase = "px-3 py-1.5 text-sm font-medium first:rounded-l-md last:rounded-r-md border border-line -ml-px first:ml-0";
const seg = (on: boolean) => `${segBase} ${on ? "z-10 border-foreground bg-foreground text-background" : "bg-surface hover:bg-foreground/5"}`;
const th = "px-2 py-1.5 font-medium";
const td = "px-2 py-1.5";

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <p className="text-sm text-secondary">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular">{value}</p>
      {note && <p className="mt-1 text-xs text-muted">{note}</p>}
    </div>
  );
}

export default async function ForecastPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireViewer();
  const params = await searchParams;
  const lineParam = first(params.line);
  const line = (PRODUCT_LINES as readonly string[]).includes(lineParam ?? "") ? (lineParam as ProductLine) : null;
  const today = todayCentral();
  const { months, rows: all } = await skuForecast(today);
  const ahead = forecastMonths(today, FORECAST_MONTHS);
  const rows = all.filter((r) => (!line || r.line === line) && (r.casesPerMonth !== 0 || r.dollarsPerMonth !== 0));

  const casesPerMonth = rows.reduce((t, r) => t + r.casesPerMonth, 0);
  const dollarsPerMonth = rows.reduce((t, r) => t + r.dollarsPerMonth, 0);
  const monthTotals = months.map((_, i) => ({
    cases: rows.reduce((t, r) => t + r.history[i].cases, 0),
    dollars: rows.reduce((t, r) => t + r.history[i].dollars, 0),
  }));
  const multiYear = new Set([...months, ...ahead].map((m) => m.slice(0, 4))).size > 1;
  const mLabel = (m: string) => monthLabel(m, multiYear);
  const range = (ms: string[]) => `${mLabel(ms[0])} – ${mLabel(ms[ms.length - 1])}`;
  const exportHref = `/api/export/forecast${line ? `?line=${line}` : ""}`;
  const packs = rows.filter((r) => r.mixesPacks).length;

  return (
    <main className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6">
      <header>
        <h1 className="text-2xl font-semibold">Forecast</h1>
        <p className="text-sm text-secondary">
          Each SKU&apos;s cases and dollars per month going forward are its average over the last {HISTORY_MONTHS} full months ({range(months)}). Amazon
          variants roll up under the base SKU and credit memos are netted, as on the Sales dashboard.
        </p>
      </header>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div role="group" aria-label="Product line" className="flex flex-wrap">
          <Link href="/forecast" aria-current={line === null ? "true" : undefined} className={seg(line === null)}>
            All lines
          </Link>
          {PRODUCT_LINES.map((l) => (
            <Link key={l} href={`/forecast?line=${l}`} aria-current={line === l ? "true" : undefined} className={seg(line === l)}>
              {PRODUCT_LINE_LABELS[l]}
            </Link>
          ))}
        </div>
        <a href={exportHref} className="rounded-md border border-line bg-surface px-3 py-1.5 text-sm font-medium hover:bg-foreground/5">
          Download CSV (next {FORECAST_MONTHS} months by SKU)
        </a>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Forecast cases per month" value={qty(casesPerMonth)} note={`${rows.length} SKUs`} />
        <Stat label="Forecast sales per month" value={money(dollarsPerMonth)} />
        <Stat label={`Next ${FORECAST_MONTHS} months: cases`} value={qty(casesPerMonth * FORECAST_MONTHS)} note={range(ahead)} />
        <Stat label={`Next ${FORECAST_MONTHS} months: sales`} value={money(dollarsPerMonth * FORECAST_MONTHS)} note={range(ahead)} />
      </div>

      <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-surface p-4">
        <div>
          <h2 className="font-semibold">Forecast by SKU</h2>
          <p className="text-sm text-secondary">
            Cases sold each month (hover for dollars), the {HISTORY_MONTHS}-month average used as the monthly forecast, and the next {FORECAST_MONTHS}{" "}
            months · highest sales first
          </p>
        </div>
        {rows.length === 0 ? (
          <p className="text-sm text-secondary">No product sales in the last {HISTORY_MONTHS} full months.</p>
        ) : (
          <div className="max-h-[40rem] overflow-auto">
            <table className="w-full min-w-[72rem] text-left text-sm">
              <thead className="sticky top-0 bg-surface text-secondary">
                <tr className="border-b border-line">
                  <th className={th} rowSpan={2}>
                    SKU
                  </th>
                  <th className={`${th} border-l border-line text-center`} colSpan={HISTORY_MONTHS}>
                    Cases sold
                  </th>
                  <th className={`${th} border-l border-line text-center`} colSpan={2}>
                    Forecast per month
                  </th>
                  <th className={`${th} border-l border-line text-center`} colSpan={2}>
                    Next {FORECAST_MONTHS} months
                  </th>
                </tr>
                <tr className="border-b border-line">
                  {months.map((m, i) => (
                    <th key={m} className={`${th} text-right ${i === 0 ? "border-l border-line" : ""}`}>
                      {mLabel(m)}
                    </th>
                  ))}
                  <th className={`${th} border-l border-line text-right`}>Cases</th>
                  <th className={`${th} text-right`}>Sales</th>
                  <th className={`${th} border-l border-line text-right`}>Cases</th>
                  <th className={`${th} text-right`}>Sales</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.sku} className="border-b border-line last:border-0">
                    <td className={td}>
                      <span className="font-medium">{r.sku}</span>
                      {r.mixesPacks && (
                        <span className="ml-1 text-xs text-muted" title="Some sales were packs, so cases mix packs and cases">
                          (packs)
                        </span>
                      )}
                      {r.description && <span className="block max-w-[18rem] truncate text-xs text-muted">{r.description}</span>}
                    </td>
                    {r.history.map((h, i) => (
                      <td key={h.month} title={money(h.dollars)} className={`${td} text-right tabular ${i === 0 ? "border-l border-line" : ""} ${h.cases === 0 ? "text-muted" : ""}`}>
                        {h.cases === 0 ? "—" : qty(h.cases)}
                      </td>
                    ))}
                    <td className={`${td} border-l border-line text-right font-semibold tabular`}>{qty(r.casesPerMonth)}</td>
                    <td className={`${td} text-right font-semibold tabular`}>{money(r.dollarsPerMonth)}</td>
                    <td className={`${td} border-l border-line text-right tabular`}>{qty(r.casesPerMonth * FORECAST_MONTHS)}</td>
                    <td className={`${td} text-right tabular`}>{money(r.dollarsPerMonth * FORECAST_MONTHS)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="sticky bottom-0 bg-surface">
                <tr className="border-t border-line font-semibold">
                  <td className={td}>Total</td>
                  {monthTotals.map((t, i) => (
                    <td key={months[i]} title={money(t.dollars)} className={`${td} text-right tabular ${i === 0 ? "border-l border-line" : ""}`}>
                      {qty(t.cases)}
                    </td>
                  ))}
                  <td className={`${td} border-l border-line text-right tabular`}>{qty(casesPerMonth)}</td>
                  <td className={`${td} text-right tabular`}>{money(dollarsPerMonth)}</td>
                  <td className={`${td} border-l border-line text-right tabular`}>{qty(casesPerMonth * FORECAST_MONTHS)}</td>
                  <td className={`${td} text-right tabular`}>{money(dollarsPerMonth * FORECAST_MONTHS)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        {packs > 0 && (
          <p className="text-xs text-muted">
            {packs} SKU{packs === 1 ? " is" : "s are"} marked (packs): some of their sales were pack variants, so their cases count packs and cases together.
          </p>
        )}
      </section>

      <details className="rounded-lg border border-line bg-surface p-4 text-sm">
        <summary className="cursor-pointer font-semibold">How the forecast is worked out</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-secondary">
          <li>
            For each SKU, cases and sales $ from QuickBooks invoices, less credit memos, are added up for each of the last {HISTORY_MONTHS} full months. This
            month isn&apos;t included because it isn&apos;t over yet.
          </li>
          <li>The forecast for every month ahead is the average of those {HISTORY_MONTHS} months. A month with no sales counts as zero.</li>
          <li>Only products count (no shipping, discounts or other non-product items). Amazon variants are included under their base SKU.</li>
        </ul>
      </details>
    </main>
  );
}
