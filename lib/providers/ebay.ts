import { UA } from "../http";
import type { Deal } from "../types";
import { isEbayUrl, isImageUrl } from "../ui/links";
import { RateLimitedError, type Provider } from "./types";

const API = "https://api.ebay.com";
// Politeness budget: 18 searches per hourly refresh (~430 Browse calls a day, far below eBay's default 5,000/day),
// run one at a time with a short pause. A 429 stops the refresh and backs off; a 401/403 stops it at once.
type Search = { category: string; categoryId?: string; q?: string };
const SEARCHES: Search[] = [
  { categoryId: "9355", category: "smartphones" },
  { categoryId: "112529", category: "audio" },
  { categoryId: "175672", category: "laptops" },
  { categoryId: "171485", category: "tablets" },
  { categoryId: "139971", category: "gaming" },
  { categoryId: "31388", category: "cameras" },
  { categoryId: "80053", category: "monitors" },
  { categoryId: "220", category: "toys" },
  { q: "smart tv", category: "tv" },
  { q: "smartwatch", category: "smartwatches" },
  { q: "soundbar", category: "audio" },
  { q: "robot vacuum", category: "robot-vacuums" },
  { q: "air fryer", category: "kitchen" },
  { q: "ssd", category: "storage" },
  { q: "gaming headset", category: "gaming" },
  { q: "bluetooth speaker", category: "audio" },
  { q: "electric toothbrush", category: "beauty" },
  { q: "coffee machine", category: "kitchen" },
];
const PAUSE_MS = Number(process.env.EBAY_CALL_DELAY_MS ?? 250);
const pause = (ms: number) => (ms > 0 ? new Promise(r => setTimeout(r, ms)) : Promise.resolve());

type Money = { value?: string; currency?: string };
type Item = {
  itemId?: string;
  title?: string;
  itemWebUrl?: string;
  image?: { imageUrl?: string };
  seller?: { username?: string };
  price?: Money;
  marketingPrice?: { originalPrice?: Money };
};

async function ebayJson<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(API + path, { ...init, headers: { ...UA, ...(init.headers as Record<string, string>) }, cache: "no-store", redirect: "error" });
  if (response.status === 429) {
    const retry = response.headers.get("retry-after");
    const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : (Date.parse(retry ?? "") - Date.now()) / 1000;
    throw new RateLimitedError(seconds > 0 ? Math.ceil(seconds) : 3600, "eBay rate limit");
  }
  if (!response.ok) throw new Error(`eBay ${path.split("?")[0]} returned HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

function toDeal(item: Item, category: string, fetchedAt: string): Deal | undefined {
  if (!item.itemId || !item.title?.trim() || !item.itemWebUrl || !isEbayUrl(item.itemWebUrl)) return;
  const original = item.marketingPrice?.originalPrice;
  if (item.price?.currency !== "EUR" || original?.currency !== "EUR") return;
  const price = Number(item.price.value);
  const oldPrice = Number(original.value);
  if (!Number.isFinite(price) || !Number.isFinite(oldPrice) || price <= 0 || oldPrice <= price) return;
  const discountPct = Math.round((1 - price / oldPrice) * 100);
  if (discountPct < 1 || discountPct >= 100) return;
  const imageUrl = item.image?.imageUrl;
  return {
    id: `ebay:${item.itemId}`, source: "ebay", nativeId: item.itemId, title: item.title,
    brand: "Unspecified", category, shop: item.seller?.username ?? null,
    price, oldPrice, discountPct, baseline: "previous_price", url: item.itemWebUrl,
    imageUrl: imageUrl && isImageUrl(imageUrl) ? imageUrl : null,
    verify: "Open the eBay listing to confirm price, availability and delivery costs to Greece.",
    fetchedAt,
  };
}

export const ebay: Provider = {
  id: "ebay", name: "eBay", kind: "marketplace", homepage: "https://www.ebay.de",
  cart: false, minDeals: 1, timeoutMs: 40_000,
  enabled: () => Boolean(process.env.EBAY_CLIENT_ID?.trim() && process.env.EBAY_CLIENT_SECRET?.trim()),
  async fetchDeals({ signal }) {
    const id = process.env.EBAY_CLIENT_ID?.trim();
    const secret = process.env.EBAY_CLIENT_SECRET?.trim();
    if (!id || !secret) throw new Error("eBay Browse credentials are missing");
    const { access_token } = await ebayJson<{ access_token?: string }>("/identity/v1/oauth2/token", {
      method: "POST", signal,
      headers: {
        authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ grant_type: "client_credentials", scope: `${API}/oauth/api_scope` }),
    });
    if (!access_token) throw new Error("eBay did not return an application token");

    const deals = new Map<string, Deal>();
    const fetchedAt = new Date().toISOString();
    let failed = 0;
    for (const [i, search] of SEARCHES.entries()) {
      signal.throwIfAborted();
      if (i > 0) await pause(PAUSE_MS);
      const params = new URLSearchParams({
        limit: "100",
        filter: "buyingOptions:{FIXED_PRICE},conditions:{NEW},deliveryCountry:GR",
      });
      if (search.categoryId) params.set("category_ids", search.categoryId);
      if (search.q) params.set("q", search.q);
      let itemSummaries: Item[] = [];
      try {
        ({ itemSummaries = [] } = await ebayJson<{ itemSummaries?: Item[] }>(`/buy/browse/v1/item_summary/search?${params}`, {
          signal,
          headers: {
            authorization: `Bearer ${access_token}`,
            "x-ebay-c-marketplace-id": "EBAY_DE",
            "x-ebay-c-enduserctx": "contextualLocation=country%3DGR",
          },
        }));
      } catch (error) {
        if (error instanceof RateLimitedError || signal.aborted || /HTTP 40[13]\b/.test(String((error as Error).message))) throw error; // stop on rate limits or credential problems
        failed++; // one bad search (e.g. a 5xx) must not discard the others
        console.warn(`[deals:ebay] search ${search.q ?? search.categoryId} failed:`, (error as Error).message);
        continue;
      }
      for (const item of itemSummaries) {
        const deal = toDeal(item, search.category, fetchedAt);
        if (deal && !deals.has(deal.id)) deals.set(deal.id, deal);
      }
    }
    if (!deals.size && failed) throw new Error(`all eBay searches failed (${failed})`);
    return { deals: [...deals.values()] };
  },
};
