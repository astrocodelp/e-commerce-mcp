import { cacheLife, cacheTag } from "next/cache";
import { enabledProviders, getProvider } from "./providers";
import { skroutzUrl } from "./providers/skroutz/parse";
import { RateLimitedError } from "./providers/types";
import { decideRefresh, failureCooldownSec, successCooldownSec } from "./cooldown";
import { readCooldown, readProviderBlob, writeCooldown, writeProviderBlob } from "./store";
import type { ProviderSnapshot, Snapshot, SourceInfo } from "./types";

/**
 * One provider's deals, cached on its own with Cache Components (`"use cache: remote"`, shared by every instance
 * and region on Vercel; plain `"use cache"` is per-instance memory, so each cold instance refetched everything).
 *
 * The first request runs the live fetch, then the result is served from cache for an hour. After that the next
 * request gets the cached copy instantly while a fresh one is built in the background (ISR-style
 * stale-while-revalidate, the `deals` profile in next.config.ts). If a refresh fails we fall back to the last
 * good snapshot (or the provider's bundled seed). Providers are cached independently, so a slow or broken source
 * never blocks or hides the others.
 *
 * A cooldown persisted in Blob (lib/cooldown.ts) keeps all instances off a source after a rate limit (>= 30m) or
 * another failure (15m), and off slow sources (refreshSeconds > 1h) until their next scheduled refresh.
 */
async function providerSnapshot(id: string): Promise<ProviderSnapshot> {
  "use cache: remote";
  cacheTag("deals", `deals:${id}`);
  const p = getProvider(id);
  if (!p) return { updatedAt: new Date().toISOString(), deals: [], campaigns: [], status: "error" };
  const every = p.refreshSeconds ?? 3600;
  const cooldown = await readCooldown(id);
  const active = decideRefresh(Date.now(), cooldown, every, cooldown ? (await readProviderBlob(id))?.updatedAt : null);
  if (!active.fetch) {
    cacheLife({ stale: 30, revalidate: Math.min(Math.max(active.secondsLeft, 300), 3600), expire: 3600 });
    const last = await readProviderBlob(id);
    const snap = last ? { ...last, campaigns: last.campaigns ?? [], status: active.status } : await fallback(id);
    return { ...snap, nextRetryAt: active.until };
  }
  /** Persist a cooldown (best effort) and return its end for the status page. */
  const pause = async (seconds: number, reason: string) => {
    const until = new Date(Date.now() + seconds * 1000).toISOString();
    await writeCooldown(id, { until, reason }).catch(() => {});
    return until;
  };
  let nextRetryAt: string | undefined;
  try {
    const previous = (await readProviderBlob(id))?.deals;
    const data = await p.fetchDeals({ signal: AbortSignal.timeout(p.timeoutMs ?? 45_000), previous });
    if (data.deals.length >= (p.minDeals ?? 5)) {
      if (every === 3600) cacheLife("deals"); else cacheLife({ stale: 300, revalidate: every, expire: Math.max(86400, every * 2) });
      const live = { updatedAt: new Date().toISOString(), deals: data.deals, campaigns: data.campaigns ?? [] };
      await writeProviderBlob(id, live).catch(() => {});
      const hold = successCooldownSec(every);
      if (hold) nextRetryAt = await pause(hold, "refreshed");
      return { ...live, status: "live", nextRetryAt };
    }
    console.warn(`[deals:${id}] only ${data.deals.length} deals, keeping the previous snapshot`);
    nextRetryAt = await pause(failureCooldownSec(), "too few deals");
  } catch (e) {
    console.warn(`[deals:${id}] refresh failed:`, e instanceof Error ? e.message : e);
    // Rate limited: back off for as long as the source asks (30m to 6h). Other failures: 15 minutes.
    nextRetryAt = await pause(failureCooldownSec(e instanceof RateLimitedError ? e.retryAfterSec : undefined), e instanceof RateLimitedError ? "rate limited" : "refresh failed");
  }
  cacheLife({ stale: 30, revalidate: 300, expire: 3600 });
  return { ...(await fallback(id)), nextRetryAt };
}

async function fallback(id: string): Promise<ProviderSnapshot> {
  const p = getProvider(id)!;
  const last = await readProviderBlob(id);
  if (last) return { ...last, campaigns: last.campaigns ?? [], status: "cached" };
  const seed = p.seed?.();
  return seed ? { ...seed, campaigns: seed.campaigns ?? [], status: "sample" } : { updatedAt: new Date().toISOString(), deals: [], campaigns: [], status: "error" };
}

/** Every enabled source merged into one snapshot, with a per-source status. */
export async function getSnapshot(): Promise<Snapshot> {
  const providers = enabledProviders();
  const parts = await Promise.all(providers.map(p => providerSnapshot(p.id)));
  const sources: SourceInfo[] = providers.map((p, i) => ({ id: p.id, name: p.name, kind: p.kind, homepage: p.homepage, cart: p.cart, status: parts[i].status, count: parts[i].deals.length, updatedAt: parts[i].deals.length ? parts[i].updatedAt : null, ...(parts[i].nextRetryAt && { nextRetryAt: parts[i].nextRetryAt }) }));
  const stamps = parts.filter(x => x.deals.length).map(x => Date.parse(x.updatedAt));
  return { updatedAt: new Date(stamps.length ? Math.max(...stamps) : 0).toISOString(), deals: parts.flatMap(x => x.deals).map(deal => deal.source === "skroutz"
    ? { ...deal, url: skroutzUrl(deal.nativeId, deal.title, deal.url) }
    : deal), campaigns: parts.flatMap(x => x.campaigns), sources };
}
