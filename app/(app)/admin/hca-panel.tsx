"use client";

import { useActionState } from "react";
import { linkHcaCustomerAction, uploadHcaMappingAction, uploadHcaUsageAction, type ActionResult } from "./actions";

export interface HcaLocationView {
  name: string;
  divisions: string[];
  customers: { id: string; name: string }[];
  suggestions: { id: string; name: string }[];
}

function Status({ state }: { state: ActionResult | null }) {
  if (!state) return null;
  return (
    <p role="status" className={`text-sm ${state.ok ? "text-[var(--delta-good)]" : "text-[var(--delta-bad)]"}`}>
      {state.message}
    </p>
  );
}

const btn = "rounded-md border border-current/30 px-2.5 py-1 text-sm hover:bg-foreground/5 disabled:opacity-50";

function LocationRow({ loc, customers, takenBy }: { loc: HcaLocationView; customers: { id: string; name: string }[]; takenBy: Map<string, string> }) {
  const [state, action, pending] = useActionState(linkHcaCustomerAction, null);
  const suggested = new Set(loc.suggestions.map((s) => s.id));
  const linked = new Set(loc.customers.map((c) => c.id));
  const others = customers.filter((c) => !suggested.has(c.id) && !linked.has(c.id));
  return (
    <tr className="border-b border-line align-top last:border-0">
      <td className="px-3 py-2">
        <span className="font-medium">{loc.name}</span>
        <span className="block text-xs text-muted">{loc.divisions.join(", ")}</span>
      </td>
      <td className="px-3 py-2">
        {loc.customers.length === 0 ? (
          <span className="text-sm text-[var(--delta-bad)]">Not linked</span>
        ) : (
          <ul className="flex flex-col gap-1">
            {loc.customers.map((c) => (
              <li key={c.id}>
                <form action={action} className="flex items-center gap-2 text-sm">
                  <input type="hidden" name="location" value={loc.name} />
                  <input type="hidden" name="customer" value={c.id} />
                  <input type="hidden" name="op" value="unlink" />
                  <span>{c.name}</span>
                  <button type="submit" disabled={pending} className="text-xs underline opacity-70 hover:opacity-100">
                    Unlink
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </td>
      <td className="px-3 py-2">
        <form action={action} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="location" value={loc.name} />
          <select name="customer" required defaultValue="" className="max-w-72 rounded-md border border-line bg-surface px-2 py-1 text-sm" aria-label={`Customer for ${loc.name}`}>
            <option value="" disabled>
              Choose a customer…
            </option>
            {loc.suggestions.filter((s) => !linked.has(s.id)).length > 0 && (
              <optgroup label="Suggested (name matches)">
                {loc.suggestions
                  .filter((s) => !linked.has(s.id))
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                      {takenBy.get(s.id) ? ` (linked to ${takenBy.get(s.id)})` : ""}
                    </option>
                  ))}
              </optgroup>
            )}
            <optgroup label="All customers">
              {others.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {takenBy.get(c.id) ? ` (linked to ${takenBy.get(c.id)})` : ""}
                </option>
              ))}
            </optgroup>
          </select>
          <button type="submit" disabled={pending} className={btn}>
            Link
          </button>
        </form>
        <Status state={state} />
      </td>
    </tr>
  );
}

export function HcaLocationsPanel({ locations, customers }: { locations: HcaLocationView[]; customers: { id: string; name: string }[] }) {
  const takenBy = new Map<string, string>();
  for (const l of locations) for (const c of l.customers) takenBy.set(c.id, l.name);
  if (locations.length === 0) return <p className="text-sm text-muted">No HCA usage file loaded yet.</p>;
  return (
    <div className="max-h-[36rem] overflow-auto rounded-lg border border-line">
      <table className="w-full min-w-[44rem] text-left text-sm">
        <thead className="sticky top-0 z-10 bg-surface text-secondary">
          <tr className="border-b border-line">
            <th className="px-3 py-1.5 font-medium">HCA location</th>
            <th className="px-3 py-1.5 font-medium">QuickBooks customers</th>
            <th className="px-3 py-1.5 font-medium">Link a customer</th>
          </tr>
        </thead>
        <tbody>
          {locations.map((l) => (
            <LocationRow key={l.name} loc={l} customers={customers} takenBy={takenBy} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function HcaUsageUpload({ summary }: { summary: string }) {
  const [state, action, pending] = useActionState(uploadHcaUsageAction, null);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-secondary">{summary}</p>
      <form action={action} className="flex flex-wrap items-center gap-2">
        <input type="file" name="file" accept=".csv,text/csv" required className="text-sm" aria-label="HCA usage CSV" />
        <button type="submit" disabled={pending} className={btn}>
          {pending ? "Uploading…" : "Upload and replace"}
        </button>
      </form>
      <Status state={state} />
    </div>
  );
}

export function HcaMappingUpload() {
  const [state, action, pending] = useActionState(uploadHcaMappingAction, null);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-secondary">
        A CSV with a <code>customer</code> column (the QuickBooks customer name, exactly as in QuickBooks) and a <code>warehouse</code> column (the HCA
        location, as in HCA&apos;s file, e.g. <code>LAKELAND SUPPLYCHAIN RDC</code>). It adds and moves links; links not in the file stay.
      </p>
      <form action={action} className="flex flex-wrap items-center gap-2">
        <input type="file" name="file" accept=".csv,text/csv" required className="text-sm" aria-label="Location mapping CSV" />
        <button type="submit" disabled={pending} className={btn}>
          {pending ? "Linking…" : "Upload and link"}
        </button>
      </form>
      <Status state={state} />
    </div>
  );
}
