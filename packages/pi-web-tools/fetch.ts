/**
 * Plain HTTP fetch path: honest user-agent, 30 s timeout, 5 MB body cap.
 * Rewrites GitHub and GitLab blob URLs to raw. Returns markdown, and an
 * escalation signal when the page looks like a bot challenge or JS shell.
 */
import { formatSize } from "@earendil-works/pi-coding-agent";
import { pageToMarkdown, type ExtractOptions } from "./extract.ts";
import { isBotChallenge, looksLikeJsShell, type Challenge } from "./challenge.ts";

const FETCH_TIMEOUT_MS = 30_000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;

export const DEFAULT_USER_AGENT = "pi-web-tools/0.1";

export interface FetchPlainOptions extends ExtractOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  userAgent?: string;
  /** Injected fetch for testing. */
  fetch?: typeof globalThis.fetch;
}

export interface FetchPlainResult {
  markdown: string;
  title?: string;
  url: string;
  escalate?: Challenge | "shell";
}

export interface RawFetchResult {
  url: string;
  contentType: string;
  body: string;
  escalate?: Challenge | "shell";
}

const GITHUB_BLOB_RE = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/blob\/([^/\s]+)\/(\S+)$/;

/** Rewrite file-view URLs to their raw-content equivalents. */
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

function timeoutSignal(signal: AbortSignal | undefined, ms: number): AbortSignal {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
}

/** Read the response body up to maxBytes, throwing past that limit. */
async function readBody(response: Response, maxBytes: number = MAX_BODY_BYTES): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return response.text();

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
  return new TextDecoder("utf-8", { fatal: false }).decode(body);
}

function isHtml(response: Response): boolean {
  const ct = response.headers.get("content-type") ?? "";
  return ct.includes("text/html") || ct.includes("application/xhtml");
}

function isTextContent(response: Response): boolean {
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

/** Wrap a plain-text body as Markdown. */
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

/** Fetch a URL and return the raw response body with escalation detection. */
export async function fetchRaw(
  url: string,
  options: FetchPlainOptions = {},
): Promise<RawFetchResult> {
  const rewritten = rewriteUrl(url);
  const signal = timeoutSignal(options.signal, options.timeoutMs ?? FETCH_TIMEOUT_MS);

  const doFetch = options.fetch ?? fetch;
  const response = await doFetch(rewritten, {
    method: "GET",
    headers: {
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "User-Agent": options.userAgent ?? DEFAULT_USER_AGENT,
    },
    redirect: "follow",
    signal,
  });

  if (!response.ok) {
    throw new Error(`Fetch failed: ${response.status} ${response.statusText}`);
  }

  const contentType = response.headers.get("content-type") ?? "";
  const body = await readBody(response);

  if (isHtml(response)) {
    const challenge = isBotChallenge(body);
    const shell = !challenge && looksLikeJsShell(body);
    return {
      url: rewritten,
      contentType,
      body,
      escalate: challenge ?? (shell ? "shell" : undefined),
    };
  }

  if (isTextContent(response)) {
    return { url: rewritten, contentType, body };
  }

  throw new Error(
    `Response is not text (Content-Type: ${contentType || "unknown"}). Binary content is not supported.`,
  );
}

/**
 * Fetch a URL and convert the response to Markdown.
 * Returns an escalation signal when the page is a bot challenge or empty JS shell.
 */
export async function fetchPlain(
  url: string,
  options: FetchPlainOptions = {},
): Promise<FetchPlainResult> {
  const raw = await fetchRaw(url, options);

  if (raw.contentType.includes("text/html") || raw.contentType.includes("application/xhtml")) {
    const page = pageToMarkdown(raw.body, options);
    return {
      markdown: page.markdown,
      title: page.title,
      url: raw.url,
      escalate: raw.escalate,
    };
  }

  return {
    markdown: textToMarkdown(raw.contentType, raw.body, raw.url),
    url: raw.url,
  };
}
