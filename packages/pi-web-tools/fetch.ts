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

const FETCH_TIMEOUT_MS = 30_000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;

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

export function filterHtml(
  html: string,
  includeSelector?: string,
  excludeSelector?: string,
): string {
  const { document } = parseHTML(html);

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

export async function fetchAndConvert(options: FetchOptions): Promise<FetchResult> {
  const headers: Record<string, string> = {
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  };
  if (options.userAgent) {
    headers["User-Agent"] = options.userAgent;
  }

  const response = await fetch(options.url, {
    method: "GET",
    headers,
    redirect: "follow",
    signal: timeoutSignal(options.signal),
  });

  if (!response.ok) {
    throw new Error(`Fetch failed with status code: ${response.status}`);
  }

  if (!isHtml(response)) {
    const ct = response.headers.get("content-type") ?? "unknown";
    throw new Error(
      `Response is not HTML (Content-Type: ${ct}). Binary and non-HTML content is not supported.`,
    );
  }

  const rawHtml = await readBody(response);
  if (!rawHtml.trim()) {
    return { markdown: "The page returned an empty response." };
  }

  const filteredHtml = filterHtml(rawHtml, options.includeSelector, options.excludeSelector);
  if (!filteredHtml.trim()) {
    return {
      markdown: "No content matched the given selectors. Try a broader includeSelector.",
    };
  }

  const td = getTurndownService(options);
  const markdown = td.turndown(filteredHtml);

  if (!markdown.trim()) {
    return { markdown: "The page content produced no markdown output after conversion." };
  }

  // Truncate if oversized
  const truncation = truncateHead(markdown, {
    maxLines: DEFAULT_MAX_LINES,
    maxBytes: DEFAULT_MAX_BYTES,
  });

  if (truncation.truncated) {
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

  return { markdown };
}
