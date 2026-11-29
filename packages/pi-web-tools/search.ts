/**
 * Web search via DuckDuckGo HTML interface. Calls are spaced by at least 1 s.
 * Falls back to the browser when plain fetch hits a challenge.
 */
import { parseHTML } from "linkedom";
import { fetchRaw } from "./fetch.ts";
import { isBotChallenge } from "./challenge.ts";
import type { WebBrowser } from "./browser.ts";

const SEARCH_BASE = "https://html.duckduckgo.com/html/";
const MIN_CALL_INTERVAL_MS = 1000;

let lastSearchAt = 0;

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

function decodeUddg(href: string): string | undefined {
  try {
    const url = new URL(href);
    const uddg = url.searchParams.get("uddg");
    if (uddg) return decodeURIComponent(uddg);
  } catch {
    // ignore
  }
  return undefined;
}

function parseResults(html: string): SearchResult[] {
  const { document } = parseHTML(html);
  const out: SearchResult[] = [];

  for (const result of document.querySelectorAll(".result")) {
    const a = result.querySelector("a.result__a");
    if (!a) continue;

    const href = a.getAttribute("href") ?? "";
    const url = decodeUddg(href) || href;
    if (!url) continue;

    const title = a.textContent?.trim() || "";
    const snippet = result.querySelector(".result__snippet")?.textContent?.trim() || "";

    out.push({ title, url, snippet });
  }

  return out;
}

/** Wait until at least 1 s has elapsed since the last search call. */
async function throttle(): Promise<void> {
  const elapsed = Date.now() - lastSearchAt;
  if (elapsed < MIN_CALL_INTERVAL_MS) {
    await new Promise((r) => setTimeout(r, MIN_CALL_INTERVAL_MS - elapsed));
  }
  lastSearchAt = Date.now();
}

export interface SearchOptions {
  signal?: AbortSignal;
  browser?: WebBrowser;
  fetch?: typeof globalThis.fetch;
}

/**
 * Search DuckDuckGo and return up to `maxResults` results.
 * Throws when the anomaly page (rate-limit) is shown.
 */
export async function duckDuckGoSearch(
  query: string,
  maxResults: number,
  options: SearchOptions = {},
): Promise<SearchResult[]> {
  await throttle();

  const url = `${SEARCH_BASE}?q=${encodeURIComponent(query)}`;

  const raw = await fetchRaw(url, {
    signal: options.signal,
    fetch: options.fetch,
  });

  if (raw.escalate) {
    if (!options.browser) {
      throw new Error("DuckDuckGo is showing a challenge page. Search blocked.");
    }
    const rendered = await options.browser.render(url, { signal: options.signal });
    if (isBotChallenge(rendered.html)) {
      throw new Error("DuckDuckGo is showing a challenge page. Search blocked.");
    }
    const results = parseResults(rendered.html);
    return results.slice(0, maxResults);
  }

  const results = parseResults(raw.body);
  return results.slice(0, maxResults);
}
