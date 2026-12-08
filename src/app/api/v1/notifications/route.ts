import { NextRequest, NextResponse } from "next/server";
import { handleApi } from "@/lib/api";
import { requireApiTenant } from "@/auth/session";
import { getNotifications } from "@/core/notifications/service";

export const instant = false;

/** GET /api/v1/notifications — live in-app notification feed for the clinic. */
export async function GET(req: NextRequest) {
  return handleApi(async () => {
    const tenant = await requireApiTenant();
    const days = Number(req.nextUrl.searchParams.get("days") ?? 7);
    const limit = Number(req.nextUrl.searchParams.get("limit") ?? 20);
    // Role-scoped: sections covering calls / messages / follow-ups are only
    // included when the caller's role may read them (provider sees follow-ups
    // but not call numbers, for example).
    const feed = await getNotifications(tenant.clinic.id, {
      days: Number.isFinite(days) ? Math.min(Math.max(days, 1), 30) : 7,
      limit: Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 50) : 20,
      permissions: tenant.permissions,
    });
    return NextResponse.json(feed);
  });
}
