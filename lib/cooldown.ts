import type { SourceStatus } from "./types";

/** Persisted per provider (public blob `cooldown/<id>.json`), so every instance and region backs off together. Non-sensitive only. */
export type Cooldown = { until: string; reason: string };

const HOUR = 3600, MIN_RATE_LIMIT = 1800, MAX_RATE_LIMIT = 6 * HOUR, ERROR_COOLDOWN = 900;

/** How long to stay away after a failed refresh: what the source asked for (min 30m, max 6h) when rate limited, else 15m. */
export const failureCooldownSec = (rateLimitedFor?: number) =>
  rateLimitedFor === undefined ? ERROR_COOLDOWN : Math.min(Math.max(rateLimitedFor, MIN_RATE_LIMIT), MAX_RATE_LIMIT);

/** Slow sources (refreshSeconds > 1h) also pause after a good refresh, so a cold instance doesn't refetch early. */
export const successCooldownSec = (refreshSeconds = HOUR) => (refreshSeconds > HOUR ? refreshSeconds : 0);

export type Decision = { fetch: true } | { fetch: false; until: string; status: SourceStatus; secondsLeft: number };

/**
 * Fetch or not? While a cooldown is active we skip the fetch and serve the last snapshot: "live" if it is still
 * younger than the provider's refresh interval (slow sources only), otherwise "cached".
 */
export function decideRefresh(now: number, cooldown: Cooldown | null, refreshSeconds = HOUR, lastUpdatedAt?: string | null): Decision {
  const until = cooldown ? Date.parse(cooldown.until) : NaN;
  if (!(until > now)) return { fetch: true };
  const age = lastUpdatedAt ? now - Date.parse(lastUpdatedAt) : Infinity;
  const fresh = refreshSeconds > HOUR && age < refreshSeconds * 1000;
  return { fetch: false, until: cooldown!.until, status: fresh ? "live" : "cached", secondsLeft: Math.ceil((until - now) / 1000) };
}
