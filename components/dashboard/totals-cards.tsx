import type { TotalsWithChange } from "@/lib/metrics/queries";
import { compactMoney, compactQty, money, qty } from "@/components/format";
import { VOCAB, type Source } from "@/lib/metrics/vocab";

// Five stat tiles: value, then the change vs the same dates last year. For sales,
// up is good for all five and colored so; for purchases the change isn't good or
// bad in itself, so it stays uncolored. The arrow and sign always show the direction.

const cards = (source: Source) => {
  const v = VOCAB[source];
  return [
    { key: "sales", label: v.money, short: compactMoney, full: money },
    { key: "units", label: `Cases ${v.verb}`, short: compactQty, full: qty },
    { key: "eaches", label: `Eaches ${v.verb}`, short: compactQty, full: qty },
    { key: "invoices", label: v.docs, short: compactQty, full: qty },
    { key: "customers", label: v.parties, short: compactQty, full: qty },
  ] as const;
};

function Delta({ change, prior, full, none, neutral }: { change: number | null; prior: number; full: (n: number) => string; none: string; neutral: boolean }) {
  if (change === null) return <p className="text-xs text-muted">{none} the same dates last year</p>;
  const up = change > 0;
  const flat = Math.abs(change) < 0.0005;
  const color = flat || neutral ? "text-secondary" : up ? "text-[var(--delta-good)]" : "text-[var(--delta-bad)]";
  const arrow = flat ? "→" : up ? "▲" : "▼";
  const sign = up ? "+" : "";
  return (
    <p className="text-xs">
      <span className={`font-semibold ${color}`}>
        <span aria-hidden>{arrow} </span>
        {sign}
        {(change * 100).toFixed(1)}%
      </span>{" "}
      <span className="text-muted">vs {full(prior)} last year</span>
    </p>
  );
}

export function TotalsCards({ totals, source = "sales" }: { totals: TotalsWithChange; source?: Source }) {
  return (
    <section aria-label="Totals" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {cards(source).map((c) => (
        <div key={c.key} className="flex flex-col gap-1 rounded-lg border border-line bg-surface p-3 last:col-span-2 sm:last:col-span-1">
          <p className="text-sm text-secondary">{c.label}</p>
          <p className="text-2xl font-semibold" title={c.full(totals.current[c.key])}>
            {c.short(totals.current[c.key])}
          </p>
          <Delta change={totals.change[c.key]} prior={totals.prior[c.key]} full={c.full} none={VOCAB[source].none} neutral={source === "purchases"} />
        </div>
      ))}
    </section>
  );
}
