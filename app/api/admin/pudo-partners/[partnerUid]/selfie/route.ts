import { NextResponse } from "next/server";
import { v2 as cloudinary } from "cloudinary";
import { adminDb } from "@/lib/firebase-admin";
import { authorizeAdminRequest } from "@/lib/server/admin-authorization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ partnerUid: string }> },
) {
  const authorization = await authorizeAdminRequest(request);
  if (!authorization.ok) return authorization.response;

  const { partnerUid } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(partnerUid)) {
    return NextResponse.json({ error: "A valid partner account is required." }, { status: 400 });
  }

  try {
    const account = await adminDb.collection("pudoPartnerAccounts").doc(partnerUid).get();
    if (!account.exists || account.data()?.accountStatus !== "active") {
      return NextResponse.json({ error: "PUDO partner account not found." }, { status: 404 });
    }

    const selfiePublicId = account.data()?.selfiePublicId;
    const expectedPrefix = `pudo-partner-identity/${partnerUid}/`;
    if (typeof selfiePublicId !== "string" ||
        !selfiePublicId.startsWith(expectedPrefix) ||
        !/^[A-Za-z0-9_-]{36}$/.test(selfiePublicId.slice(expectedPrefix.length))) {
      return NextResponse.json({ error: "No valid identity selfie has been submitted." }, { status: 404 });
    }

    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;
    if (!cloudName || !apiKey || !apiSecret) {
      return NextResponse.json({ error: "Private image storage is not configured on the server." }, { status: 503 });
    }

    cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
    const asset = await cloudinary.api.resource(selfiePublicId, {
      resource_type: "image",
      type: "authenticated",
    });
    if (asset.public_id !== selfiePublicId || asset.type !== "authenticated" ||
        !["jpg", "jpeg", "png", "webp"].includes(String(asset.format).toLowerCase())) {
      return NextResponse.json({ error: "The stored identity image could not be validated." }, { status: 404 });
    }

    const expiresAt = Math.floor(Date.now() / 1000) + 300;
    const url = cloudinary.utils.private_download_url(selfiePublicId, asset.format, {
      resource_type: "image",
      type: "authenticated",
      expires_at: expiresAt,
      attachment: false,
    });

    return NextResponse.json({
      url,
      expiresAt: new Date(expiresAt * 1000).toISOString(),
    }, {
      headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
    });
  } catch {
    return NextResponse.json(
      { error: "Unable to retrieve the partner identity photograph." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
