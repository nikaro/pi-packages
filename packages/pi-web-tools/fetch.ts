import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import TurndownService from "turndown";
import * as turndownPluginGfm from "turndown-plugin-gfm";
import { parseHTML } from "linkedom";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  truncateHead,
  type TruncationResult,
} from "@earendil-works/pi-coding-agent";
import { exaFetch } from "./exa.ts";

const FETCH_TIMEOUT_MS = 30_000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;

// An honest product user-agent rather than a spoofed browser one: sites that
// reject unknown clients pass, while bot protection can still identify us.
export const DEFAULT_USER_AGENT = "pi-web-fetch/0.1";

export interface FetchOptions {
  url: string;
  includeSelector?: string;
  excludeSelector?: string;
  userAgent?: string;
  pluginTable?: boolean;
  pluginStrikethrough?: boolean;
  strongDelimiter?: string;
  signal?: AbortSignal;
}

export interface FetchResult {
  markdown: string;
  /** The URL actually fetched, after any rewriting. */
  url: string;
  truncated?: TruncationResult;
  fullOutputPath?: string;
}

export function getTurndownService(options: FetchOptions): TurndownService {
  const td = new TurndownService({
    headingStyle: "atx",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    strongDelimiter: (options.strongDelimiter === "__" ? "__" : "**") as "**" | "__",
  });

  const plugins: TurndownService.Plugin[] = [];
  if (options.pluginTable) {
    plugins.push(turndownPluginGfm.tables);
  }
  if (options.pluginStrikethrough) {
    plugins.push(turndownPluginGfm.strikethrough);
  }
  if (plugins.length > 0) {
    td.use(plugins);
  }

  return td;
}

const timeoutSignal = (signal?: AbortSignal): AbortSignal =>
  signal
    ? AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)])
    : AbortSignal.timeout(FETCH_TIMEOUT_MS);

/**
 * Reads the response body up to maxBytes, throwing past that limit. Reading
 * via the stream keeps oversized pages from ever landing in memory whole.
 */
export async function readBody(
  response: Response,
  maxBytes: number = MAX_BODY_BYTES,
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    return response.text();
  }

  const chunks: Uint8Array[] = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      throw new Error(
        `Response body exceeds ${formatSize(maxBytes)} and was not loaded. ` +
          "The page is too large to convert.",
      );
    }
    chunks.push(value);
  }

  const body = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(body);
}

export function isHtml(response: Response): boolean {
  const ct = response.headers.get("content-type") ?? "";
  return ct.includes("text/html") || ct.includes("application/xhtml");
}

// Cloudflare-style bot-protection challenges are HTML pages that look like
// ordinary content to a converter; detecting them lets the tool fail with a
// clear message instead of returning the challenge as junk markdown.
const CHALLENGE_MARKERS = [
  "Just a moment",
  "Verify you are human",
  "__cf_chl_",
  "cdn-cgi/challenge-platform",
];

export function isBotChallenge(mitigatedHeader: string | null, body: string): boolean {
  if (mitigatedHeader?.toLowerCase().includes("challenge")) return true;
  return CHALLENGE_MARKERS.some((marker) => body.includes(marker));
}

// GitHub file views serve an app page whose useful content is buried under
// hundreds of kilobytes of site chrome; the raw endpoint serves the file
// itself. Refs containing slashes (e.g. "feature/x") are not resolvable from
// the URL alone and will fail the raw fetch.
const GITHUB_BLOB_RE = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/blob\/([^/\s]+)\/(\S+)$/;

/**
 * Rewrites file-view URLs to their raw-content equivalents:
 * - github.com/{owner}/{repo}/blob/{ref}/{path} → raw.githubusercontent.com
 * - any host with a GitLab "/-/blob/" marker (self-hosted, nested groups)
 *   → the same path with "/-/raw/"
 */
export function rewriteUrl(url: string): string {
  const gh = url.match(GITHUB_BLOB_RE);
  if (gh) {
    return `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}/${gh[3]}/${gh[4]}`;
  }
  const queryStart = url.search(/[?#]/);
  const path = queryStart === -1 ? url : url.slice(0, queryStart);
  const idx = path.indexOf("/-/blob/");
  if (idx !== -1) {
    const suffix = queryStart === -1 ? "" : url.slice(queryStart);
    return `${path.slice(0, idx)}/-/raw/${path.slice(idx + "/-/blob/".length)}${suffix}`;
  }
  return url;
}

/** True for non-HTML responses that are still readable text. */
export function isTextContent(response: Response): boolean {
  if (isHtml(response)) return false;
  const ct = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  return (
    ct.startsWith("text/") ||
    ct === "application/json" ||
    ct === "application/xml" ||
    ct === "application/yaml" ||
    ct.endsWith("+json") ||
    ct.endsWith("+xml")
  );
}

/**
 * Wraps a plain-text body as markdown: Markdown content is passed through
 * as-is (raw .md files are usually labeled text/plain, so the URL extension
 * is checked too); everything else goes into a fenced code block.
 */
export function textToMarkdown(contentType: string, body: string, url?: string): string {
  const ct = contentType.split(";")[0].trim().toLowerCase();
  if (ct === "text/markdown" || (ct === "text/plain" && url && /\.(md|markdown|mdx)$/i.test(url))) {
    return body;
  }
  const lang =
    ct === "application/json" || ct.endsWith("+json")
      ? "json"
      : ct === "application/xml" || ct.endsWith("+xml")
        ? "xml"
        : ct === "text/csv"
          ? "csv"
          : ct === "application/yaml" || ct === "text/yaml"
            ? "yaml"
            : "";
  const fence = body.includes("```") ? "````" : "```";
  return `${fence}${lang}\n${body}\n${fence}`;
}

// Extraction defaults for sites whose useful content sits inside a known
// main element, surrounded by heavy chrome. Each rule is matched against the
// full URL to allow path-scoping (e.g. only PyPI project pages).
interface SiteRule {
  match: RegExp;
  includeSelector?: string;
  excludeSelector?: string;
}

const SITE_RULES: SiteRule[] = [
  {
    match: /^https:\/\/[^/]*\.wikipedia\.org\//i,
    includeSelector: "#mw-content-text",
    excludeSelector: ".navbox, .vertical-navbox, .mw-editsection, .hatnote",
  },
  {
    match: /^https:\/\/developer\.mozilla\.org\//i,
    includeSelector: "#content",
  },
  {
    match: /^https:\/\/pypi\.org\/project\//i,
    includeSelector: "#content",
  },
];

/** Site-specific selectors used when the caller does not pass their own. */
export function siteSelectors(url: string): {
  includeSelector?: string;
  excludeSelector?: string;
} {
  const rule = SITE_RULES.find((r) => r.match.test(url));
  return rule
    ? { includeSelector: rule.includeSelector, excludeSelector: rule.excludeSelector }
    : {};
}

export function filterHtml(
  html: string,
  includeSelector?: string,
  excludeSelector?: string,
): string {
  const { document } = parseHTML(html);

  // Embedded scripts, templates, and vector graphics never contribute
  // readable content; left in place they leak as JSON/text noise in the
  // converted markdown.
  for (const el of document.querySelectorAll("script, style, noscript, template, iframe, svg")) {
    el.remove();
  }

  // Exclude first — remove matching elements from the tree
  if (excludeSelector) {
    for (const el of document.querySelectorAll(excludeSelector)) {
      el.remove();
    }
  }

  // Include — if specified, only keep matching elements
  if (includeSelector) {
    const keep = document.querySelectorAll(includeSelector);
    if (keep.length === 0) {
      return "";
    }
    // Serialize only the matching elements
    let result = "";
    for (const el of keep) {
      result += el.outerHTML + "\n";
    }
    return result;
  }

  return document.documentElement?.outerHTML ?? html;
}

async function finalize(markdown: string): Promise<Omit<FetchResult, "url">> {
  const truncation = truncateHead(markdown, {
    maxLines: DEFAULT_MAX_LINES,
    maxBytes: DEFAULT_MAX_BYTES,
  });

  if (!truncation.truncated) {
    return { markdown };
  }

  const tempDir = await mkdtemp(join(tmpdir(), "pi-web-fetch-"));
  const tempFile = join(tempDir, "output.md");
  await writeFile(tempFile, markdown, "utf8");

  const truncatedLines = truncation.totalLines - truncation.outputLines;
  const truncatedBytes = truncation.totalBytes - truncation.outputBytes;

  const notice =
    `\n\n[Output truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines` +
    ` (${formatSize(truncation.outputBytes)} of ${formatSize(truncation.totalBytes)}).` +
    ` ${truncatedLines} lines (${formatSize(truncatedBytes)}) omitted.` +
    ` Full output saved to: ${tempFile}]`;

  return {
    markdown: truncation.content + notice,
    truncated: truncation,
    fullOutputPath: tempFile,
  };
}

export async function fetchAndConvert(options: FetchOptions): Promise<FetchResult> {
  const url = rewriteUrl(options.url);

  const headers: Record<string, string> = {
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "User-Agent": options.userAgent ?? DEFAULT_USER_AGENT,
  };

  const response = await fetch(url, {
    method: "GET",
    headers,
    redirect: "follow",
    signal: timeoutSignal(options.signal),
  });

  if (!response.ok) {
    throw new Error(`Fetch failed with status code: ${response.status}`);
  }

  const contentType = response.headers.get("content-type") ?? "";

  if (isHtml(response)) {
    const rawHtml = await readBody(response);
    if (isBotChallenge(response.headers.get("cf-mitigated"), rawHtml)) {
      throw new Error(
        "Blocked by bot protection (Cloudflare challenge). The page requires JavaScript " +
          "execution and cannot be fetched; try opening it in a browser or finding the content elsewhere.",
      );
    }
    if (!rawHtml.trim()) {
      return { url, markdown: "The page returned an empty response." };
    }

    const site = siteSelectors(url);
    const filteredHtml = filterHtml(
      rawHtml,
      options.includeSelector ?? site.includeSelector,
      options.excludeSelector ?? site.excludeSelector,
    );
    if (!filteredHtml.trim()) {
      return {
        url,
        markdown: "No content matched the given selectors. Try a broader includeSelector.",
      };
    }

    const td = getTurndownService(options);
    const markdown = td.turndown(filteredHtml);

    if (!markdown.trim()) {
      return {
        url,
        markdown: "The page content produced no markdown output after conversion.",
      };
    }

    return { url, ...(await finalize(markdown)) };
  }

  if (isTextContent(response)) {
    const raw = await readBody(response);
    if (!raw.trim()) {
      return { url, markdown: "The page returned an empty response." };
    }
    return { url, ...(await finalize(textToMarkdown(contentType, raw, url))) };
  }

  throw new Error(
    `Response is not text (Content-Type: ${contentType || "unknown"}). ` +
      "Binary content is not supported.",
  );
}

export type FetchProvider = "exa" | "local";

export interface FetchOutcome extends FetchResult {
  provider: FetchProvider;
}

/**
 * Exa's fetch returns clean page content but has no selector/user-agent
 * knobs, so only plain fetches are delegated to it; anything customized
 * goes straight to the local fetcher. Exa failures (rate limit, network)
 * fall back to the local fetcher.
 */
export async function fetchWithFallback(
  options: FetchOptions,
  exaFetchFn: typeof exaFetch = exaFetch,
  localFetchFn: typeof fetchAndConvert = fetchAndConvert,
): Promise<FetchOutcome> {
  const plain =
    !options.includeSelector &&
    !options.excludeSelector &&
    !options.userAgent &&
    !options.pluginTable &&
    !options.pluginStrikethrough &&
    options.strongDelimiter === undefined;

  if (plain) {
    try {
      const markdown = await exaFetchFn(options.url, options.signal);
      return { markdown, url: options.url, provider: "exa" };
    } catch {
      // fall through to the local fetcher
    }
  }

  const result = await localFetchFn(options);
  return { ...result, provider: "local" };
}
