import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

test("ebay account-deletion endpoint answers the challenge and acks notifications", async () => {
  process.env.EBAY_VERIFICATION_TOKEN = "t".repeat(40);
  process.env.EBAY_DELETION_ENDPOINT = "https://example.test/api/ebay/account-deletion";
  const { GET, POST } = await import("../app/api/ebay/account-deletion/route");
  const res = await GET(new Request("https://example.test/api/ebay/account-deletion?challenge_code=abc123"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json");
  const expected = createHash("sha256").update("abc123" + "t".repeat(40) + "https://example.test/api/ebay/account-deletion").digest("hex");
  assert.deepEqual(await res.json(), { challengeResponse: expected });
  assert.equal((await GET(new Request("https://example.test/api/ebay/account-deletion"))).status, 400);
  assert.equal((await POST(new Request("https://example.test/api/ebay/account-deletion", { method: "POST", body: "{}" }))).status, 200);
});
