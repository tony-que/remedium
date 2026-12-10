"use client";

import { useActionState } from "react";
import { carrierMappingAction, type ActionResult } from "./actions";

export interface CarrierMappingView {
  match: string;
  carrierKey: number;
  carrierName: string | null;
}

function Status({ state }: { state: ActionResult | null }) {
  if (!state) return null;
  return (
    <p role="status" className={`text-sm ${state.ok ? "text-[var(--delta-good)]" : "text-[var(--delta-bad)]"}`}>
      {state.message}
    </p>
  );
}

const input = "rounded-md border border-line bg-surface px-2 py-1 text-sm";
const btn = "rounded-md border border-current/30 px-2.5 py-1 text-sm hover:bg-foreground/5 disabled:opacity-50";

/** Ship via → 17TRACK carrier, for freight PRO numbers 17TRACK can't recognize on its own. */
export function CarrierMappingsPanel({ mappings }: { mappings: CarrierMappingView[] }) {
  const [state, action, pending] = useActionState(carrierMappingAction, null);
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line p-4">
      <div>
        <h3 className="font-semibold">Freight carriers</h3>
        <p className="text-sm opacity-70">
          17TRACK can&apos;t tell which freight carrier a PRO number belongs to. When an invoice&apos;s Ship via contains the text below, the app tells 17TRACK the carrier.
          Find a carrier&apos;s ID on 17TRACK&apos;s carrier list: it&apos;s the number in the carrier&apos;s page address (AAA Cooper&apos;s is …/100343-aaa-cooper).
        </p>
      </div>
      {mappings.length > 0 && (
        <table className="w-full max-w-2xl text-left text-sm">
          <thead className="opacity-70">
            <tr className="border-b border-line">
              <th className="px-2 py-1.5 font-medium">Ship via contains</th>
              <th className="px-2 py-1.5 font-medium">17TRACK carrier</th>
              <th className="px-2 py-1.5" />
            </tr>
          </thead>
          <tbody>
            {mappings.map((m) => (
              <tr key={m.match} className="border-b border-line last:border-0">
                <td className="px-2 py-1.5">{m.match}</td>
                <td className="px-2 py-1.5">
                  {m.carrierName ? `${m.carrierName} ` : ""}
                  <span className="opacity-70">({m.carrierKey})</span>
                </td>
                <td className="px-2 py-1.5 text-right">
                  <form action={action}>
                    <input type="hidden" name="match" value={m.match} />
                    <input type="hidden" name="op" value="delete" />
                    <button type="submit" disabled={pending} className="text-xs underline opacity-70 hover:opacity-100">
                      Remove
                    </button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form action={action} className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm">
          Ship via contains
          <input name="match" required placeholder="estes" className={input} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          17TRACK carrier ID
          <input name="carrierKey" required inputMode="numeric" pattern="[0-9]+" placeholder="100343" className={`${input} w-28`} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Carrier name (optional)
          <input name="carrierName" placeholder="Estes Express Lines" className={input} />
        </label>
        <button type="submit" disabled={pending} className={btn}>
          {pending ? "Saving…" : "Add"}
        </button>
      </form>
      <Status state={state} />
    </div>
  );
}
