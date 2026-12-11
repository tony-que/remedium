// Sends an email through Resend's API with the same key and sender as the
// sign-in links (AUTH_RESEND_KEY, EMAIL_FROM).

export const RESEND_URL = "https://api.resend.com/emails";

export function emailConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.AUTH_RESEND_KEY?.trim() && env.EMAIL_FROM?.trim());
}

export async function sendEmail(
  msg: { to: string; subject: string; html: string; text: string },
  opts: { fetchImpl?: typeof fetch; env?: Record<string, string | undefined> } = {},
): Promise<void> {
  const env = opts.env ?? process.env;
  if (!emailConfigured(env)) throw new Error("Email isn't set up (AUTH_RESEND_KEY and EMAIL_FROM).");
  const res = await (opts.fetchImpl ?? fetch)(RESEND_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.AUTH_RESEND_KEY!.trim()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.EMAIL_FROM!.trim(), to: [msg.to], subject: msg.subject, html: msg.html, text: msg.text }),
    cache: "no-store",
  });
  if (!res.ok) {
    const body = (await res.text().catch(() => "")).slice(0, 200);
    throw new Error(`Resend refused the email to ${msg.to} (HTTP ${res.status})${body ? `: ${body}` : ""}`);
  }
}
