/**
 * Bot-challenge detection: the pages a plain HTTP client gets instead of the
 * content. To a converter they look like ordinary content, so recognising them
 * is what lets the fetch path escalate to the browser instead of returning the
 * challenge as junk Markdown.
 *
 * The JavaScript challenges (Anubis, Cloudflare) are what the browser path is
 * for. DuckDuckGo's anomaly page is a picture puzzle that no browser solves on
 * its own; it is recognised so it can be reported instead of parsed.
 */
import { parseHTML } from "linkedom";
import { parseStripped } from "./extract.ts";

/**
 * Body text, in characters, under which a page that loads external scripts is
 * taken for an empty shell rather than a short page.
 */
export const MAX_SHELL_TEXT_CHARS = 500;

export type Challenge = "anubis" | "cloudflare" | "duckduckgo" | "generic";

interface Signature {
  name: Challenge;
  /** Matched against the page title, entity-decoded. */
  title?: RegExp;
  /** Matched anywhere in the HTML: script ids and paths unique to the challenge. */
  markers?: RegExp[];
}

/** Challenge signatures, most specific first. */
const SIGNATURES: Signature[] = [
  { name: "anubis", title: /not a bot/i, markers: [/id="anubis_challenge"/] },
  {
    name: "cloudflare",
    title: /just a moment/i,
    markers: [/__cf_chl_/, /cdn-cgi\/challenge-platform/],
  },
  { name: "duckduckgo", markers: [/anomaly-modal/, /anomaly\/images\/challenge\//] },
  { name: "generic", title: /verify you are human|checking your browser/i },
];

/** The challenge a page is, or undefined when it is content. */
export function isBotChallenge(html: string): Challenge | undefined {
  const doc = parseHTML(html).document;
  const title: string = doc.documentElement ? (doc.title ?? "") : "";
  for (const signature of SIGNATURES) {
    if (signature.title?.test(title) || signature.markers?.some((marker) => marker.test(html))) {
      return signature.name;
    }
  }
  return undefined;
}

/**
 * Whether a page is an empty shell that JavaScript fills in later: it loads
 * external scripts and almost no text is left once they are stripped. A short
 * page with an analytics script lands here too; the browser renders it just
 * the same, only slower.
 */
export function looksLikeJsShell(html: string): boolean {
  if (parseHTML(html).document.querySelectorAll("script[src]").length === 0) return false;
  const text: string = parseStripped(html).body?.textContent ?? "";
  return text.trim().length < MAX_SHELL_TEXT_CHARS;
}
