import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { sendEmail } from "@/lib/email/send";
import { trackingUrl } from "@/lib/shipments/track17";
import { FBM_STORE, veeqoShipped, type ShippedRow } from "./queries";

// The daily "Remedium FBM shipments" email: every shipment from the Remedium
// FBM Veeqo store shipped the day before (Central time), with the same columns
// as the Amazon tab's table, to the users an admin picked. Sent once per day
// (a retried cron doesn't send it again); sent even when there were none, so a
// quiet day reads as quiet rather than as a broken email.

export const FBM_REPORT = "fbm_shipments";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const time = (d: Date | null) => (d ? new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" }).format(d) : "");
const longDay = (ymd: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(new Date(`${ymd}T00:00:00Z`));

/** The day before `today` (YYYY-MM-DD). */
export const dayBefore = (today: string) => new Date(new Date(`${today}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);

export function fbmEmail(day: string, rows: ShippedRow[], appUrl: string | null): { subject: string; html: string; text: string } {
  const units = rows.reduce((t, r) => t + r.units, 0);
  const subject = `${FBM_STORE} shipments for ${longDay(day)}: ${rows.length}`;
  const td = 'style="padding:6px 8px;border-bottom:1px solid #e5e7eb;vertical-align:top;font-size:13px"';
  const th = 'style="padding:6px 8px;border-bottom:2px solid #d1d5db;text-align:left;font-size:12px;color:#4b5563"';
  const body = rows
    .map((r) => {
      const track = r.trackingNumber ? `<a href="${esc(r.trackingUrl ?? trackingUrl(r.trackingNumber))}">${esc(r.trackingNumber)}</a>` : "—";
      const shipTo = [r.shipToName ? `<strong>${esc(r.shipToName)}</strong>` : "", esc(r.shipToAddress ?? r.shipTo ?? "")].filter(Boolean).join("<br>") || "—";
      return `<tr><td ${td}>${esc(time(r.shippedAt))}</td><td ${td}>${esc(r.orderNumber ?? "—")}</td><td ${td}>${shipTo}</td><td ${td}>${esc(r.skus ?? "—")}</td><td ${td} align="right">${r.units}</td><td ${td}>${esc([r.carrier, r.service].filter(Boolean).join(" · ") || "—")}</td><td ${td}>${track}</td></tr>`;
    })
    .join("");
  const link = appUrl ? `<p style="font-size:13px;color:#4b5563">See them in the Cockpit: <a href="${esc(appUrl)}/amazon">${esc(appUrl)}/amazon</a></p>` : "";
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#111827">
<h2 style="font-size:18px;margin:0 0 4px">${esc(FBM_STORE)} shipments: ${esc(longDay(day))}</h2>
<p style="font-size:14px;margin:0 0 12px;color:#374151">${rows.length ? `${rows.length} shipment${rows.length === 1 ? "" : "s"}, ${units} unit${units === 1 ? "" : "s"}.` : "No shipments that day."}</p>
${rows.length ? `<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%"><thead><tr><th ${th}>Shipped</th><th ${th}>Order</th><th ${th}>Ship to</th><th ${th}>SKUs</th><th ${th}>Units</th><th ${th}>Carrier</th><th ${th}>Tracking</th></tr></thead><tbody>${body}</tbody></table>` : ""}
${link}
<p style="font-size:12px;color:#6b7280">Sent daily by the Remedium Cockpit. An admin can change who gets it on the admin page.</p>
</div>`;
  const text = [
    `${FBM_STORE} shipments: ${longDay(day)}`,
    rows.length ? `${rows.length} shipments, ${units} units.` : "No shipments that day.",
    "",
    ...rows.map((r) =>
      [time(r.shippedAt), r.orderNumber ?? "", [r.shipToName, r.shipToAddress ?? r.shipTo].filter(Boolean).join(", "), r.skus ?? "", `${r.units} units`, [r.carrier, r.service].filter(Boolean).join(" "), r.trackingNumber ?? ""].join(" | "),
    ),
    appUrl ? `\n${appUrl}/amazon` : "",
  ].join("\n");
  return { subject, html, text };
}

export type FbmSendResult = { status: "sent"; recipients: number; rows: number } | { status: "skipped"; reason: string };

/**
 * Sends yesterday's email to every subscriber, once per day. `to` sends to just
 * that address instead (an admin's test), without marking the day as sent.
 */
export async function sendFbmEmail(opts: { today: string; to?: string; fetchImpl?: typeof fetch; env?: Record<string, string | undefined>; actor?: string }): Promise<FbmSendResult> {
  const env = opts.env ?? process.env;
  const day = dayBefore(opts.today);
  const recipients = opts.to ? [opts.to] : (await prisma.emailReportRecipient.findMany({ where: { report: FBM_REPORT }, orderBy: { email: "asc" } })).map((r) => r.email);
  if (recipients.length === 0) return { status: "skipped", reason: "nobody is set to get it" };
  if (!opts.to && (await prisma.emailReportSend.findUnique({ where: { report_forDate: { report: FBM_REPORT, forDate: new Date(`${day}T00:00:00Z`) } } }))) {
    return { status: "skipped", reason: `already sent for ${day}` };
  }
  const { rows } = await veeqoShipped(day, opts.today, FBM_STORE, 1000);
  const host = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  const appUrl = (env.AUTH_URL?.trim() || env.NEXTAUTH_URL?.trim() || (host ? `https://${host}` : "")).replace(/\/+$/, "") || null;
  const msg = fbmEmail(day, [...rows].reverse(), appUrl);
  const failures: string[] = [];
  for (const to of recipients) {
    try {
      await sendEmail({ to, ...msg }, { fetchImpl: opts.fetchImpl, env });
    } catch (e) {
      failures.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (failures.length === recipients.length) throw new Error(failures[0]);
  if (!opts.to) {
    await prisma.emailReportSend.create({
      data: { report: FBM_REPORT, forDate: new Date(`${day}T00:00:00Z`), recipients: recipients.length - failures.length, rows: rows.length, error: failures.length ? failures.join("; ").slice(0, 500) : null },
    });
  }
  await audit(opts.actor ?? "cron", "report_email_sent", { report: FBM_REPORT, day, recipients: recipients.length - failures.length, rows: rows.length, test: !!opts.to });
  return { status: "sent", recipients: recipients.length - failures.length, rows: rows.length };
}
