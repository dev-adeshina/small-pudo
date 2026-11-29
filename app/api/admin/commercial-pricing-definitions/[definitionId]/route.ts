import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function disabled() {
  return NextResponse.json({
    error: "This legacy commercial pricing or route-distance API is disabled in staging. Use Admin transport pricing at /admin/transport-pricing and calculate Google Maps road distance from the exact shipment in /admin/shipments.",
  }, { status: 410 });
}

export async function GET() { return disabled(); }
export async function POST() { return disabled(); }
export async function PUT() { return disabled(); }
export async function PATCH() { return disabled(); }
export async function DELETE() { return disabled(); }
