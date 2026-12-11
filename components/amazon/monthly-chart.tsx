"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { compactMoney, money, monthLabel, qty } from "@/components/format";
import type { AmazonMonth } from "@/lib/amazon/queries";

// Amazon by month: order revenue (purchase date) beside net proceeds (posted
// date). Hairline grid and 24px max bars, as on Sales.

const AXIS_TICK = { fill: "var(--text-muted)", fontSize: 12 };

export function AmazonMonthlyChart({ months }: { months: AmazonMonth[] }) {
  if (months.length === 0) return <p className="py-10 text-center text-sm text-muted">No Amazon data in this range yet.</p>;
  const multiYear = new Set(months.map((m) => m.month.slice(0, 4))).size > 1;
  return (
    <div>
      <div className="mb-2 flex gap-4 text-xs text-secondary">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[var(--series-1)]" /> Order revenue
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[var(--series-1-muted)]" /> Net proceeds (after fees and refunds)
        </span>
      </div>
      <div className="h-64 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={months} margin={{ top: 8, right: 4, bottom: 0, left: 4 }} barCategoryGap="15%" barGap={2}>
            <CartesianGrid vertical={false} stroke="var(--grid)" strokeWidth={1} />
            <XAxis dataKey="month" tickFormatter={(m: string) => monthLabel(m, multiYear)} tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: "var(--axis)" }} interval="preserveStartEnd" minTickGap={8} />
            <YAxis tickFormatter={(n: number) => compactMoney(n)} tick={AXIS_TICK} tickLine={false} axisLine={false} width={56} />
            <Tooltip
              cursor={{ fill: "var(--foreground)", fillOpacity: 0.05 }}
              content={({ active, payload }) => {
                const m = active && payload?.[0]?.payload ? (payload[0].payload as AmazonMonth) : null;
                if (!m) return null;
                return (
                  <div className="rounded-md border border-line bg-surface px-3 py-2 text-sm shadow-md">
                    <p className="font-semibold">{monthLabel(m.month)}</p>
                    <p className="tabular">Order revenue {money(m.revenue)} · {qty(m.units)} units</p>
                    <p className="tabular">Net proceeds {money(m.net)}</p>
                    <p className="tabular text-secondary">Amazon fees {money(m.fees)}</p>
                  </div>
                );
              }}
            />
            <Bar dataKey="revenue" fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
            <Bar dataKey="net" fill="var(--series-1-muted)" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
