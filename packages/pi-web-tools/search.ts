import { exaSearch } from "./exa.ts";

export interface SearchResult {
  position: number;
  title: string;
  link: string;
  snippet: string;
}

export type SearchProvider = "exa" | "duckduckgo";

export interface SearchOutcome {
  text: string;
  provider: SearchProvider;
  resultCount?: number;
}

/* Randomized browser fingerprints — same strategy as the original Python script. */
const _USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
];

const _ACCEPT_LANGUAGES = [
  "en-US,en;q=0.9",
  "en-US,en;q=0.9,es;q=0.8",
  "en-GB,en;q=0.9,en-US;q=0.8",
  "en-US,en;q=0.5",
  "en-CA,en;q=0.9,en-US;q=0.8",
];

const _ANOMALY_MARKERS = ["anomaly-modal", "/anomaly.js", "Unfortunately, bots use DuckDuckGo too"];

const _MIN_GAP_MS = 500;
const _MAX_GAP_MS = 2000;

let _lastSearchTime = 0;

function _pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function _buildHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": _pick(_USER_AGENTS),
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": _pick(_ACCEPT_LANGUAGES),
    "Accept-Encoding": "gzip",
    Connection: "keep-alive",
    "Upgrade-Insecure-Requests": "1",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-User": "?1",
    "Cache-Control": "max-age=0",
  };
  if (Math.random() < 0.5) {
    headers["DNT"] = "1";
  }
  return headers;
}

function _cleanDdgUrl(raw: string): string {
  if (raw.startsWith("//duckduckgo.com/l/?uddg=")) {
    const encoded = raw.split("uddg=")[1]?.split("&")[0];
    if (encoded) {
      try {
        return decodeURIComponent(encoded);
      } catch {
        // fall through
      }
    }
  }
  return raw;
}

/**
 * Lightweight tag-state scanner that extracts result-link and result-snippet
 * entries from DuckDuckGo Lite HTML. No DOM parser needed — the markup is
 * regular enough for a state machine.
 */
export function parseResults(html: string, maxResults: number): SearchResult[] {
  const results: SearchResult[] = [];

  let pos = 0;
  let current: SearchResult | null = null;
  let capturing = false;
  let captureBuffer = "";
  let inResultLink = false;
  let inResultSnippet = false;

  while (pos < html.length && results.length < maxResults) {
    if (html[pos] !== "<") {
      if (capturing) {
        captureBuffer += html[pos];
      }
      pos++;
      continue;
    }

    // Start of a tag
    pos++; // skip '<'

    // Check for closing tag
    const isClosing = html[pos] === "/";
    if (isClosing) pos++;

    // Read tag name
    let tagName = "";
    while (pos < html.length && /[a-zA-Z0-9]/.test(html[pos])) {
      tagName += html[pos];
      pos++;
    }
    tagName = tagName.toLowerCase();

    // Read attributes (simple key="value" or key='value')
    const attrs: Record<string, string> = {};
    while (pos < html.length && html[pos] !== ">") {
      // Skip whitespace
      while (pos < html.length && /\s/.test(html[pos])) pos++;
      if (html[pos] === ">" || html[pos] === "/") break;

      // Read attribute name
      let attrName = "";
      while (pos < html.length && html[pos] !== "=" && html[pos] !== ">" && !/\s/.test(html[pos])) {
        attrName += html[pos];
        pos++;
      }
      attrName = attrName.toLowerCase();

      // Skip to value if =
      if (html[pos] === "=") {
        pos++;
        let quote = html[pos];
        if (quote === '"' || quote === "'") {
          pos++;
          let value = "";
          while (pos < html.length && html[pos] !== quote) {
            value += html[pos];
            pos++;
          }
          pos++; // skip closing quote
          attrs[attrName] = value;
        } else {
          // Unquoted value
          let value = "";
          while (pos < html.length && html[pos] !== ">" && !/\s/.test(html[pos])) {
            value += html[pos];
            pos++;
          }
          attrs[attrName] = value;
        }
      }
    }

    // Skip to end of tag (handles self-closing "... />")
    if (html[pos] === "/") pos++;
    if (html[pos] === ">") pos++;

    // Self-closing tag like <br />
    // (already handled by the > above)

    if (isClosing) {
      if (capturing) {
        if (inResultLink && tagName === "a") {
          if (current) {
            current.title = decodeHtmlEntities(captureBuffer.trim());
          }
          inResultLink = false;
          capturing = false;
          captureBuffer = "";
        } else if (inResultSnippet && tagName === "td") {
          if (current) {
            current.snippet = decodeHtmlEntities(captureBuffer.trim());
            current.position = results.length + 1;
            results.push(current);
            current = null;
          }
          inResultSnippet = false;
          capturing = false;
          captureBuffer = "";
        }
      }
      continue;
    }

    // Opening tag
    const classes = attrs["class"]?.split(/\s+/) ?? [];

    if (tagName === "a" && classes.includes("result-link") && results.length < maxResults) {
      if (current && current.link) {
        // Commit any previous incomplete result
        current.position = results.length + 1;
        results.push(current);
        current = null;
      }
      current = { position: 0, title: "", link: _cleanDdgUrl(attrs["href"] ?? ""), snippet: "" };
      inResultLink = true;
      capturing = true;
      captureBuffer = "";
    } else if (tagName === "td" && classes.includes("result-snippet") && current !== null) {
      inResultSnippet = true;
      capturing = true;
      captureBuffer = "";
    }
  }

  // Commit any pending result
  if (current && current.link && results.length < maxResults) {
    current.position = results.length + 1;
    results.push(current);
  }

  return results;
}

export function decodeHtmlEntities(text: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
  };
  // Single pass so already-decoded sequences (e.g. "&amp;lt;") are not
  // decoded a second time.
  return text.replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return named[body] ?? match;
  });
}

const SEARCH_TIMEOUT_MS = 30_000;

export async function search(
  query: string,
  maxResults: number = 10,
  signal?: AbortSignal,
): Promise<SearchResult[]> {
  if (!query.trim()) {
    throw new Error("query is required");
  }

  maxResults = Math.max(1, Math.min(maxResults, 20));

  const gap = Math.floor(Math.random() * (_MAX_GAP_MS - _MIN_GAP_MS + 1)) + _MIN_GAP_MS;
  const elapsed = Date.now() - _lastSearchTime;
  if (elapsed < gap) {
    await new Promise((resolve) => setTimeout(resolve, gap - elapsed));
  }
  _lastSearchTime = Date.now();

  const url = "https://lite.duckduckgo.com/lite/?q=" + encodeURIComponent(query);
  const headers = _buildHeaders();

  const response = await fetch(url, {
    method: "GET",
    headers,
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)])
      : AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });

  if (response.status === 202) {
    throw new Error(
      "DuckDuckGo is rate-limiting this machine. Wait a few minutes before retrying.",
    );
  }
  if (response.status !== 200) {
    throw new Error(`Search failed with status code: ${response.status}`);
  }

  const content = await response.text();

  for (const marker of _ANOMALY_MARKERS) {
    if (content.includes(marker)) {
      throw new Error(
        "DuckDuckGo is rate-limiting this machine. Wait a few minutes before retrying.",
      );
    }
  }

  const results = parseResults(content, maxResults);
  return results;
}

export function formatResults(results: SearchResult[]): string {
  if (results.length === 0) {
    return "No results found.";
  }
  const lines: string[] = [`Found ${results.length} search result(s):\n`];
  for (const r of results) {
    lines.push(`${r.position}. ${r.title}`);
    lines.push(`   URL: ${r.link}`);
    lines.push(`   Summary: ${r.snippet}\n`);
  }
  return lines.join("\n");
}

/**
 * Exa first (semantic search, clean highlights, anonymous tier via its MCP
 * server), DuckDuckGo Lite as the free fallback when Exa is rate-limited,
 * unauthenticated, or unreachable. Any Exa failure falls back rather than
 * surfacing, so the tool keeps working without an EXA_API_KEY.
 */
export async function searchWithFallback(
  query: string,
  maxResults: number = 10,
  signal?: AbortSignal,
  exaSearchFn: typeof exaSearch = exaSearch,
  ddgSearchFn: typeof search = search,
): Promise<SearchOutcome> {
  try {
    const text = await exaSearchFn(query, maxResults, signal);
    return { text, provider: "exa" };
  } catch {
    const results = await ddgSearchFn(query, maxResults, signal);
    return { text: formatResults(results), provider: "duckduckgo", resultCount: results.length };
  }
}
