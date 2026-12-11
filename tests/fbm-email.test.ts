import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { dayBefore, FBM_REPORT, fbmEmail, sendFbmEmail } from "@/lib/amazon/fbm-email";

// The daily Remedium FBM shipments email, against a fake Resend.

const ENV = { AUTH_RESEND_KEY: "re_test", EMAIL_FROM: "Cockpit <cockpit@example.com>", AUTH_URL: "https://cockpit.example.com/" };
const USERS = ["fbm-a@example.com", "fbm-b@example.com", "fbm-c@example.com"];
const sent: { to: string[]; subject: string; html: string; auth: string | null }[] = [];
let failFor: string | null = null;
const fakeResend: typeof fetch = async (input, init) => {
  expect(String(input)).toBe("https://api.resend.com/emails");
  const body = JSON.parse(String(init?.body));
  if (body.to[0] === failFor) return new Response("blocked", { status: 422 });
  sent.push({ to: body.to, subject: body.subject, html: body.html, auth: new Headers(init?.headers).get("authorization") });
  return new Response(JSON.stringify({ id: "x" }), { status: 200 });
};

const ship = (key: string, store: string, at: string, extra: Record<string, unknown> = {}) => ({
  veeqoOrderId: key,
  shipmentKey: "1",
  orderNumber: `ORD-${key}`,
  channel: store,
  shippedAt: new Date(at),
  carrier: "UPS",
  service: "Ground",
  trackingNumber: `1Z${key}`,
  shipToName: "Pat <Buyer>",
  shipToAddress: "12 Elm St, Austin, TX 78701",
  skus: "REMSF99B-AMZ",
  units: 2,
  ...extra,
});

const cleanup = async () => {
  await prisma.emailReportSend.deleteMany({ where: { report: FBM_REPORT } });
  await prisma.allowedUser.deleteMany({ where: { email: { in: USERS } } });
  await prisma.$executeRaw`TRUNCATE veeqo_shipments`;
};

beforeAll(async () => {
  await cleanup();
  await prisma.allowedUser.createMany({ data: USERS.map((email) => ({ email, addedBy: "test" })) });
  await prisma.veeqoShipment.createMany({
    data: [
      // Central is on daylight time (UTC−5) from March 8, 2026.
      ship("1", "Remedium FBM", "2026-03-09T15:00:00Z"), // Mar 9, 10:00 am Central
      ship("2", "Remedium FBM", "2026-03-10T04:30:00Z"), // Mar 9, 11:30 pm Central
      ship("3", "Remedium FBM", "2026-03-10T06:00:00Z"), // Mar 10, 1:00 am Central: today, not in it
      ship("4", "Website", "2026-03-09T16:00:00Z"), // another store
    ],
  });
});
afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

describe("FBM shipments email", () => {
  it("covers the day before, escaped, with tracking links", () => {
    expect(dayBefore("2026-03-01")).toBe("2026-02-28");
    const m = fbmEmail("2026-03-09", [{ orderNumber: "A&B", channel: "Remedium FBM", shippedAt: null, carrier: null, service: null, trackingNumber: "1Z9", trackingUrl: null, shipTo: null, shipToName: "Pat <Buyer>", shipToAddress: null, skus: null, units: 1 }], null);
    expect(m.subject).toBe("Remedium FBM shipments for Monday, March 9, 2026: 1");
    expect(m.html).toContain("A&amp;B");
    expect(m.html).toContain("Pat &lt;Buyer&gt;");
    expect(m.html).toContain('href="https://t.17track.net/en#nums=1Z9"');
  });

  it("does nothing when nobody is subscribed", async () => {
    expect(await sendFbmEmail({ today: "2026-03-10", fetchImpl: fakeResend, env: ENV })).toEqual({ status: "skipped", reason: "nobody is set to get it" });
    expect(sent).toEqual([]);
  });

  it("sends yesterday's Remedium FBM shipments to each subscriber, once per day", async () => {
    await prisma.emailReportRecipient.createMany({ data: USERS.slice(0, 2).map((email) => ({ report: FBM_REPORT, email })) });
    const r = await sendFbmEmail({ today: "2026-03-10", fetchImpl: fakeResend, env: ENV });
    expect(r).toEqual({ status: "sent", recipients: 2, rows: 2 });
    expect(sent.map((s) => s.to[0])).toEqual(USERS.slice(0, 2));
    expect(sent[0].auth).toBe("Bearer re_test");
    expect(sent[0].subject).toBe("Remedium FBM shipments for Monday, March 9, 2026: 2");
    // Oldest first; today's and other stores' shipments left out.
    expect(sent[0].html.indexOf("ORD-1")).toBeLessThan(sent[0].html.indexOf("ORD-2"));
    expect(sent[0].html).not.toContain("ORD-3");
    expect(sent[0].html).not.toContain("ORD-4");
    expect(sent[0].html).toContain("https://cockpit.example.com/amazon");

    expect(await sendFbmEmail({ today: "2026-03-10", fetchImpl: fakeResend, env: ENV })).toEqual({ status: "skipped", reason: "already sent for 2026-03-09" });
    expect(sent).toHaveLength(2);
  });

  it("sends a test to one address without marking the day, and keeps going past one bad address", async () => {
    sent.length = 0;
    const t = await sendFbmEmail({ today: "2026-03-11", to: USERS[2], fetchImpl: fakeResend, env: ENV });
    expect(t).toMatchObject({ status: "sent", recipients: 1, rows: 1 });
    expect(await prisma.emailReportSend.count({ where: { report: FBM_REPORT, forDate: new Date("2026-03-10T00:00:00Z") } })).toBe(0);

    failFor = USERS[0];
    const r = await sendFbmEmail({ today: "2026-03-11", fetchImpl: fakeResend, env: ENV });
    expect(r).toMatchObject({ status: "sent", recipients: 1 });
    const row = await prisma.emailReportSend.findFirstOrThrow({ where: { report: FBM_REPORT, forDate: new Date("2026-03-10T00:00:00Z") } });
    expect(row.error).toContain("fbm-a@example.com");
    failFor = null;
  });

  it("drops a removed user from the list", async () => {
    await prisma.allowedUser.delete({ where: { email: USERS[1] } });
    expect((await prisma.emailReportRecipient.findMany({ where: { report: FBM_REPORT } })).map((r) => r.email)).toEqual([USERS[0]]);
  });

  it("says so when email isn't set up", async () => {
    await expect(sendFbmEmail({ today: "2026-03-12", fetchImpl: fakeResend, env: {} })).rejects.toThrow("Email isn't set up");
  });
});
