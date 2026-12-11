"use client";

import { useActionState } from "react";
import { sendFbmTestAction, setFbmRecipientsAction, type ActionResult } from "./actions";

function Status({ state }: { state: ActionResult | null }) {
  if (!state) return null;
  return (
    <p role="status" className={`text-sm ${state.ok ? "text-[var(--delta-good)]" : "text-[var(--delta-bad)]"}`}>
      {state.message}
    </p>
  );
}

const btn = "rounded-md border border-current/30 px-2.5 py-1 text-sm hover:bg-foreground/5 disabled:opacity-50";

/** Pick who gets the daily Remedium FBM shipments email, and send yourself a test. */
export function FbmEmailPanel({
  users,
  recipients,
  emailReady,
  lastSent,
}: {
  users: string[];
  recipients: string[];
  emailReady: boolean;
  lastSent: string | null;
}) {
  const [saveState, save, saving] = useActionState(setFbmRecipientsAction, null);
  const [testState, test, testing] = useActionState(async () => sendFbmTestAction(), null);
  const on = new Set(recipients);
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line p-4">
      <div>
        <h3 className="font-semibold">Daily Remedium FBM shipments email</h3>
        <p className="text-sm opacity-70">
          Each morning (about 7:10 Central), the people ticked below get yesterday&apos;s Remedium FBM shipments from Veeqo: ship-to name and address, SKUs,
          units, carrier and tracking.{lastSent ? ` Last sent ${lastSent}.` : ""}
          {!emailReady && " Email isn't set up yet (AUTH_RESEND_KEY and EMAIL_FROM in Vercel)."}
        </p>
      </div>
      <form action={save} className="flex flex-col gap-2">
        <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
          {users.map((u) => (
            <label key={u} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="email" value={u} defaultChecked={on.has(u)} />
              {u}
            </label>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={saving} className={btn}>
            {saving ? "Saving…" : "Save recipients"}
          </button>
          <button type="button" disabled={testing || !emailReady} onClick={() => test()} className={btn}>
            {testing ? "Sending…" : "Send me yesterday's email now"}
          </button>
        </div>
      </form>
      <Status state={saveState} />
      <Status state={testState} />
    </div>
  );
}
