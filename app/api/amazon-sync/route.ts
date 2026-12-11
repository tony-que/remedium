import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runAmazonSync } from "@/lib/amazon/sync";

// Hourly Amazon sync (Seller Central orders and finances, Veeqo shipments),
// called by the host's scheduler (vercel.json) with
// "Authorization: Bearer <CRON_SECRET>". Admins use Refresh Amazon on /admin instead.

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(header: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16 || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  if (!authorized(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const r = await runAmazonSync({ trigger: "cron" });
  if (r.status === "busy") return NextResponse.json({ status: "busy", runningSince: r.runningSince }, { status: 409 });
  return NextResponse.json(
    { status: r.status, runId: r.runId.toString(), note: r.note, error: r.error },
    { status: r.status === "succeeded" ? 200 : 500 },
  );
}
