import Link from "next/link";
import { requireViewer } from "@/lib/access";
import { PRODUCT_LINE_LABELS, PRODUCT_LINES, todayCentral, type ProductLine } from "@/lib/metrics/filters";
import { customerForecast, FORECAST_MONTHS, forecastMonths, HISTORY_MONTHS, skuForecast, type ForecastRow } from "@/lib/forecast/forecast";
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

type View = "sku" | "customer";

export default async function ForecastPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireViewer();
  const params = await searchParams;
  const lineParam = first(params.line);
  const line = (PRODUCT_LINES as readonly string[]).includes(lineParam ?? "") ? (lineParam as ProductLine) : null;
  const customerId = first(params.customer) || null;
  const view: View = first(params.view) === "customer" && !customerId ? "customer" : "sku";
  const today = todayCentral();
  const ahead = forecastMonths(today, FORECAST_MONTHS);

  // When one customer's SKUs are shown, the customer forecast gives its name.
  const [{ months, rows: all }, customers] = await Promise.all([
    view === "customer" ? customerForecast(today, line) : skuForecast(today, customerId),
    customerId ? customerForecast(today, null) : Promise.resolve(null),
  ]);
  const customerName = customerId ? (customers?.rows.find((c) => c.sku === customerId)?.description ?? "this customer") : null;
  const rows = all.filter((r) => (view === "customer" || !line || r.line === line) && (r.casesPerMonth !== 0 || r.dollarsPerMonth !== 0));

  const casesPerMonth = rows.reduce((t, r) => t + r.casesPerMonth, 0);
  const dollarsPerMonth = rows.reduce((t, r) => t + r.dollarsPerMonth, 0);
  const monthTotals = months.map((_, i) => ({
    cases: rows.reduce((t, r) => t + r.history[i].cases, 0),
    dollars: rows.reduce((t, r) => t + r.history[i].dollars, 0),
  }));
  const multiYear = new Set([...months, ...ahead].map((m) => m.slice(0, 4))).size > 1;
  const mLabel = (m: string) => monthLabel(m, multiYear);
  const range = (ms: string[]) => `${mLabel(ms[0])} – ${mLabel(ms[ms.length - 1])}`;
  const href = (p: { view?: View; line?: ProductLine | null; customer?: string | null }) => {
    const u = new URLSearchParams();
    const v = p.view ?? view;
    const c = p.customer === undefined ? customerId : p.customer;
    const l = p.line === undefined ? line : p.line;
    if (v === "customer" && !c) u.set("view", "customer");
    if (l) u.set("line", l);
    if (c) u.set("customer", c);
    const q = u.toString();
    return `/forecast${q ? `?${q}` : ""}`;
  };
  const exportHref = `/api/export/forecast${href({}).replace("/forecast", "")}`;
  const packs = view === "sku" ? rows.filter((r) => r.mixesPacks).length : 0;
  const byCustomer = view === "customer";
  const unit = byCustomer ? "customers" : "SKUs";

  return (
    <main className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6">
      <header>
        <h1 className="text-2xl font-semibold">Forecast</h1>
        <p className="text-sm text-secondary">
          Each {byCustomer ? "customer" : "SKU"}&apos;s cases and dollars per month going forward are its average over the last {HISTORY_MONTHS} full months ({range(months)}).
          Amazon variants roll up under the base SKU and credit memos are netted, as on the Sales dashboard.
        </p>
      </header>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap gap-3">
          <div role="group" aria-label="Forecast by" className="flex flex-wrap">
            <Link href={href({ view: "sku", customer: null })} aria-current={!byCustomer && !customerId ? "true" : undefined} className={seg(!byCustomer && !customerId)}>
              By SKU
            </Link>
            <Link href={href({ view: "customer", customer: null })} aria-current={byCustomer || customerId ? "true" : undefined} className={seg(byCustomer || !!customerId)}>
              By customer
            </Link>
          </div>
          <div role="group" aria-label="Product line" className="flex flex-wrap">
            <Link href={href({ line: null })} aria-current={line === null ? "true" : undefined} className={seg(line === null)}>
              All lines
            </Link>
            {PRODUCT_LINES.map((l) => (
              <Link key={l} href={href({ line: l })} aria-current={line === l ? "true" : undefined} className={seg(line === l)}>
                {PRODUCT_LINE_LABELS[l]}
              </Link>
            ))}
          </div>
        </div>
        <a href={exportHref} className="rounded-md border border-line bg-surface px-3 py-1.5 text-sm font-medium hover:bg-foreground/5">
          Download CSV (next {FORECAST_MONTHS} months by {byCustomer ? "customer" : "SKU"}{customerName ? ` for ${customerName}` : ""})
        </a>
      </div>

      {customerId && (
        <p className="text-sm">
          Showing <strong>{customerName}</strong>&apos;s forecast by SKU.{" "}
          <Link href={href({ view: "customer", customer: null })} className="underline underline-offset-4">
            Back to all customers
          </Link>
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Forecast cases per month" value={qty(casesPerMonth)} note={`${rows.length} ${unit}`} />
        <Stat label="Forecast sales per month" value={money(dollarsPerMonth)} />
        <Stat label={`Next ${FORECAST_MONTHS} months: cases`} value={qty(casesPerMonth * FORECAST_MONTHS)} note={range(ahead)} />
        <Stat label={`Next ${FORECAST_MONTHS} months: sales`} value={money(dollarsPerMonth * FORECAST_MONTHS)} note={range(ahead)} />
      </div>

      <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-surface p-4">
        <div>
          <h2 className="font-semibold">{byCustomer ? "Forecast by customer" : customerName ? `Forecast by SKU: ${customerName}` : "Forecast by SKU"}</h2>
          <p className="text-sm text-secondary">
            {byCustomer ? "Sales $ each month (hover for cases)" : "Cases sold each month (hover for dollars)"}, the {HISTORY_MONTHS}-month average used as the monthly forecast,
            and the next {FORECAST_MONTHS} months · highest sales first{byCustomer ? " · click a customer to see its SKUs" : ""}
          </p>
        </div>
        {rows.length === 0 ? (
          <p className="text-sm text-secondary">No product sales in the last {HISTORY_MONTHS} full months.</p>
        ) : (
          <ForecastTable rows={rows} months={months} mLabel={mLabel} monthTotals={monthTotals} casesPerMonth={casesPerMonth} dollarsPerMonth={dollarsPerMonth} byCustomer={byCustomer} linkFor={(r) => href({ customer: r.sku })} />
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
            For each SKU (or customer), cases and sales $ from QuickBooks invoices, less credit memos, are added up for each of the last {HISTORY_MONTHS} full months.
            This month isn&apos;t included because it isn&apos;t over yet.
          </li>
          <li>The forecast for every month ahead is the average of those {HISTORY_MONTHS} months. A month with no sales counts as zero.</li>
          <li>Only products count (no shipping, discounts or other non-product items). Amazon variants are included under their base SKU.</li>
          <li>By customer, cases add up all of a customer&apos;s products, so sales $ is usually the more useful number there.</li>
        </ul>
      </details>
    </main>
  );
}

function ForecastTable({
  rows,
  months,
  mLabel,
  monthTotals,
  casesPerMonth,
  dollarsPerMonth,
  byCustomer,
  linkFor,
}: {
  rows: ForecastRow[];
  months: string[];
  mLabel: (m: string) => string;
  monthTotals: { cases: number; dollars: number }[];
  casesPerMonth: number;
  dollarsPerMonth: number;
  byCustomer: boolean;
  linkFor: (r: ForecastRow) => string;
}) {
  const hist = (cases: number, dollars: number) => (byCustomer ? (dollars === 0 ? "—" : money(dollars)) : cases === 0 ? "—" : qty(cases));
  const hover = (cases: number, dollars: number) => (byCustomer ? `${qty(cases)} cases` : money(dollars));
  return (
    <div className="max-h-[40rem] overflow-auto">
      <table className="w-full min-w-[72rem] text-left text-sm">
        <thead className="sticky top-0 bg-surface text-secondary">
          <tr className="border-b border-line">
            <th className={th} rowSpan={2}>
              {byCustomer ? "Customer" : "SKU"}
            </th>
            <th className={`${th} border-l border-line text-center`} colSpan={months.length}>
              {byCustomer ? "Sales" : "Cases sold"}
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
                {byCustomer ? (
                  <Link href={linkFor(r)} className="font-medium underline-offset-4 hover:underline">
                    {r.description}
                  </Link>
                ) : (
                  <>
                    <span className="font-medium">{r.sku}</span>
                    {r.mixesPacks && (
                      <span className="ml-1 text-xs text-muted" title="Some sales were packs, so cases mix packs and cases">
                        (packs)
                      </span>
                    )}
                    {r.description && <span className="block max-w-[18rem] truncate text-xs text-muted">{r.description}</span>}
                  </>
                )}
              </td>
              {r.history.map((h, i) => (
                <td
                  key={h.month}
                  title={hover(h.cases, h.dollars)}
                  className={`${td} text-right tabular ${i === 0 ? "border-l border-line" : ""} ${(byCustomer ? h.dollars : h.cases) === 0 ? "text-muted" : ""}`}
                >
                  {hist(h.cases, h.dollars)}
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
              <td key={months[i]} title={hover(t.cases, t.dollars)} className={`${td} text-right tabular ${i === 0 ? "border-l border-line" : ""}`}>
                {byCustomer ? money(t.dollars) : qty(t.cases)}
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
  );
}
