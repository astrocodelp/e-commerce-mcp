import { createHash } from "node:crypto";

/**
 * eBay "marketplace account deletion" endpoint, required before eBay enables a Production keyset.
 * https://developer.ebay.com/develop/guides/buy/marketplace-user-account-deletion
 *
 *  - GET  ?challenge_code=...  eBay verifies the endpoint: answer with sha256(challengeCode + verificationToken + endpoint).
 *  - POST                      eBay notifies that a user deleted their account. This app stores no eBay user data
 *                              (it only reads public listings), so there is nothing to delete: acknowledge with 200.
 *
 * Env: EBAY_VERIFICATION_TOKEN (32-80 chars, the same value you enter in eBay's portal) and optionally
 * EBAY_DELETION_ENDPOINT (the exact https URL registered in eBay's portal; defaults to this request's URL).
 */
const JSON_HEADERS = { "content-type": "application/json", "cache-control": "no-store" };

export async function GET(req: Request) {
  const url = new URL(req.url);
  const challenge = url.searchParams.get("challenge_code");
  const token = process.env.EBAY_VERIFICATION_TOKEN?.trim();
  if (!token) return Response.json({ error: "EBAY_VERIFICATION_TOKEN is not configured" }, { status: 503, headers: JSON_HEADERS });
  if (!challenge) return Response.json({ error: "challenge_code is required" }, { status: 400, headers: JSON_HEADERS });
  const endpoint = process.env.EBAY_DELETION_ENDPOINT?.trim() || `${url.origin}${url.pathname}`;
  const challengeResponse = createHash("sha256").update(challenge).update(token).update(endpoint).digest("hex");
  return Response.json({ challengeResponse }, { status: 200, headers: JSON_HEADERS });
}

export async function POST(req: Request) {
  await req.text().catch(() => ""); // nothing stored: we hold no eBay user data
  return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
}
