/**
 * HTML to Markdown. A page that holds an article is read with Mozilla
 * Readability and only the article is converted; any other page is converted
 * whole. turndown produces the Markdown in both cases.
 *
 * The plain-fetch and the browser path both end here, so a page reads the
 * same whether it came over HTTP or after its JavaScript ran.
 */
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";

/**
 * Elements that never hold readable content; left in place they leak as
 * script and style text in the Markdown.
 */
const STRIP_SELECTOR = "script, style, noscript, template, iframe, svg";

/**
 * Shortest article, in characters of text, worth preferring to the whole page.
 * Below it Readability most likely latched onto a banner or a menu.
 */
export const MIN_ARTICLE_CHARS = 200;

export interface ExtractOptions {
  /** CSS selector; only matching elements are converted. */
  includeSelector?: string;
  /** CSS selector; matching elements are removed before conversion. */
  excludeSelector?: string;
}

export interface ExtractedPage {
  markdown: string;
  title: string;
  /** "article" when Readability found one, "full" for the filtered page. */
  extraction: "article" | "full";
}

export interface Article {
  title: string;
  byline?: string;
  excerpt?: string;
  /** HTML of the article body. */
  content: string;
  /** Length of the article text, in characters. */
  textLength: number;
}

type ParsedDocument = ReturnType<typeof parseHTML>["document"];

export function createTurndown(): TurndownService {
  return new TurndownService({
    headingStyle: "atx",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
  });
}

/** Parse `html`, drop the unreadable elements, and remove what `excludeSelector` matches. */
export function parseStripped(html: string, excludeSelector?: string): ParsedDocument {
  const { document } = parseHTML(html);
  for (const element of document.querySelectorAll(STRIP_SELECTOR)) element.remove();
  if (excludeSelector) {
    for (const element of document.querySelectorAll(excludeSelector)) element.remove();
  }
  return document;
}

/** Serialize the body, or only the elements `includeSelector` matches. */
function serialize(document: ParsedDocument, includeSelector?: string): string {
  if (!includeSelector) return (document.body ?? document.documentElement)?.outerHTML ?? "";
  const parts: string[] = [];
  for (const element of document.querySelectorAll(includeSelector)) parts.push(element.outerHTML);
  return parts.join("\n");
}

/** Read the article of a page, or undefined when Readability finds none. */
export function extractArticle(html: string): Article | undefined {
  const document = parseStripped(html);
  // Readability empties the document while it works: read the title first.
  const fallbackTitle = document.title ?? "";
  let parsed: ReturnType<Readability<string>["parse"]> = null;
  try {
    parsed = new Readability(document).parse();
  } catch {
    // Readability throws on documents it cannot score (no body, broken markup).
    return undefined;
  }
  if (!parsed?.content) return undefined;
  return {
    title: parsed.title || fallbackTitle,
    byline: parsed.byline ?? undefined,
    excerpt: parsed.excerpt ?? undefined,
    content: parsed.content,
    textLength: (parsed.textContent ?? "").trim().length,
  };
}

/** Convert a page to Markdown: its article when it has one, the page otherwise. */
export function pageToMarkdown(html: string, options: ExtractOptions = {}): ExtractedPage {
  const document = parseStripped(html, options.excludeSelector);
  const title = document.title ?? "";
  // An include selector states exactly what the caller wants; article
  // detection could only narrow it further.
  if (!options.includeSelector) {
    // Readability mutates the document it is given, so it works on a copy.
    const article = extractArticle(document.documentElement?.outerHTML ?? "");
    if (article && article.textLength >= MIN_ARTICLE_CHARS) {
      const body = createTurndown().turndown(article.content).trim();
      // Readability drops the heading it took the title from; put it back.
      if (body)
        return {
          markdown: `# ${article.title}\n\n${body}`,
          title: article.title,
          extraction: "article",
        };
    }
  }
  const markdown = createTurndown().turndown(serialize(document, options.includeSelector)).trim();
  return { markdown, title, extraction: "full" };
}
