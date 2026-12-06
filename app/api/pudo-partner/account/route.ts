import { NextResponse } from "next/server";
import { v2 as cloudinary } from "cloudinary";
import { adminAuth } from "@/lib/firebase-admin";
import { pudoPartnerPortalStore } from "@/lib/server/pudo-partner-portal-store";
import { authorizePudoPartner } from "@/lib/server/pudo-partner-workspace-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function response(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const match = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i);
  if (!match) return response({ error: "Registration authentication is required." }, 401);
  let decoded: Awaited<ReturnType<typeof adminAuth.verifyIdToken>>;
  try {
    decoded = await adminAuth.verifyIdToken(match[1], true);
  } catch {
    return response({ error: "Your registration session is invalid or expired." }, 401);
  }
  if (!decoded.email) return response({ error: "A valid email address is required." }, 400);
  let body: unknown;
  try { body = await request.json(); } catch { return response({ error: "A valid JSON body is required." }, 400); }
  try {
    const profile = await pudoPartnerPortalStore.registerPartner(decoded.uid, decoded.email, body as {
      businessName: string; contactName: string; phone: string;
    });
    return response({ profile }, 201);
  } catch (error) {
    return response({ error: error instanceof Error ? error.message : "Unable to register partner account." }, 400);
  }
}

export async function PATCH(request: Request) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  let body: unknown;
  try { body = await request.json(); } catch { return response({ error: "A valid JSON body is required." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return response({ error: "A valid partner profile is required." }, 400);
  }
  try {
    const selfiePublicId = "selfiePublicId" in body && typeof body.selfiePublicId === "string"
      ? body.selfiePublicId
      : "";
    if (!selfiePublicId.startsWith(`pudo-partner-identity/${auth.uid}/`)) {
      return response({ error: "Upload your selfie through the partner profile form before submitting." }, 400);
    }

    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;
    if (!cloudName || !apiKey || !apiSecret) {
      return response({ error: "Private image storage is not configured on the server." }, 503);
    }
    cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
    const asset = await cloudinary.api.resource(selfiePublicId, {
      resource_type: "image",
      type: "authenticated",
    });
    if (asset.public_id !== selfiePublicId || asset.type !== "authenticated") {
      return response({ error: "The submitted selfie asset could not be verified as a private upload." }, 400);
    }

    const profile = await pudoPartnerPortalStore.completePartnerProfile(auth.uid, body as {
      legalName: string; nin: string; selfiePublicId: string;
    });
    return response({ profile });
  } catch (error) {
    return response({ error: error instanceof Error ? error.message : "Unable to complete partner profile." }, 400);
  }
}

export async function GET(request: Request) {
  const auth = await authorizePudoPartner(request);
  if (!auth.ok) return response({ error: auth.error }, auth.status);
  try {
    return response({ profile: await pudoPartnerPortalStore.getPartner(auth.uid) });
  } catch (error) {
    return response({ error: error instanceof Error ? error.message : "Unable to load partner account." }, 403);
  }
}
