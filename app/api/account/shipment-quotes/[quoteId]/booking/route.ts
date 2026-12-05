import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Retired pre-canonical quotation flow. Staging uses canonical shipments,
 * Admin transport pricing and the customer /account/quotes workflow.
 */
function disabled() {
  return NextResponse.json({
    error: "This legacy quotation endpoint is disabled in staging. Submit and track canonical shipments through /account/shipments and view current quotations through /account/quotes.",
  }, { status: 410 });
}

export async function GET() { return disabled(); }
export async function POST() { return disabled(); }
export async function PUT() { return disabled(); }
export async function PATCH() { return disabled(); }
export async function DELETE() { return disabled(); }
