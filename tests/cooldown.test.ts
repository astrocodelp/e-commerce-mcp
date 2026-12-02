import test from "node:test";
import assert from "node:assert/strict";
import { decideRefresh, failureCooldownSec, successCooldownSec } from "../lib/cooldown";

const NOW = Date.parse("2026-12-02T12:00:00Z");
const at = (sec: number) => new Date(NOW + sec * 1000).toISOString();

test("cooldown: no cooldown, an expired one, or a bad date means fetch", () => {
  assert.deepEqual(decideRefresh(NOW, null), { fetch: true });
  assert.deepEqual(decideRefresh(NOW, { until: at(-1), reason: "x" }), { fetch: true });
  assert.deepEqual(decideRefresh(NOW, { until: "garbage", reason: "x" }), { fetch: true });
});
test("cooldown: active cooldown skips the fetch and serves cached", () => {
  const d = decideRefresh(NOW, { until: at(600), reason: "rate limited" }, 3600, at(-60));
  assert.deepEqual(d, { fetch: false, until: at(600), status: "cached", secondsLeft: 600 });
});
test("cooldown: slow sources report live while the last snapshot is younger than refreshSeconds", () => {
  const c = { until: at(3600), reason: "refreshed" };
  assert.equal((decideRefresh(NOW, c, 21600, at(-3600)) as { status: string }).status, "live");
  assert.equal((decideRefresh(NOW, c, 21600, at(-21601)) as { status: string }).status, "cached");
  assert.equal((decideRefresh(NOW, c, 21600, null) as { status: string }).status, "cached");
  assert.equal((decideRefresh(NOW, c, 3600, at(-60)) as { status: string }).status, "cached"); // hourly sources never claim live while paused
});
test("cooldown: durations", () => {
  assert.equal(failureCooldownSec(), 900);
  assert.equal(failureCooldownSec(60), 1800);
  assert.equal(failureCooldownSec(7200), 7200);
  assert.equal(failureCooldownSec(10 * 3600), 6 * 3600);
  assert.equal(successCooldownSec(), 0);
  assert.equal(successCooldownSec(3600), 0);
  assert.equal(successCooldownSec(21600), 21600);
});
