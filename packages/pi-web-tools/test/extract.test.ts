import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractArticle, pageToMarkdown, parseStripped } from "../extract.ts";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const article = fixture("article.html");
const shell = fixture("shell.html");

describe("extractArticle", () => {
  it("reads the article, its title and byline out of a page full of chrome", () => {
    const found = extractArticle(article);
    expect(found?.title).toBe("Proof-of-work challenges explained — Example Blog");
    expect(found?.byline).toBe("Ada Lovelace");
    expect(found?.content).toContain("crypto.subtle.digest");
    expect(found?.content).not.toContain("Buy our stuff");
    expect(found?.textLength).toBeGreaterThan(200);
  });

  it("finds nothing in a JavaScript shell", () => {
    expect(extractArticle(shell)).toBeUndefined();
  });
});

describe("pageToMarkdown", () => {
  it("converts only the article of an article page", () => {
    const page = pageToMarkdown(article);
    expect(page.extraction).toBe("article");
    expect(page.title).toBe("Proof-of-work challenges explained — Example Blog");
    expect(page.markdown).toContain("# Proof-of-work challenges explained");
    expect(page.markdown).toContain(
      '```\nconst hash = await crypto.subtle.digest("SHA-256", data);\n```',
    );
    for (const noise of ["Buy our stuff", "Sponsor", "tracking", "Privacy", "Home"]) {
      expect(page.markdown).not.toContain(noise);
    }
  });

  it("falls back to the whole page when there is no article", () => {
    const page = pageToMarkdown(shell);
    expect(page.extraction).toBe("full");
    expect(page.title).toBe("App");
    expect(page.markdown).toBe("");
  });

  it("keeps only what an include selector matches, without article detection", () => {
    const page = pageToMarkdown(article, { includeSelector: "aside.ad" });
    expect(page.extraction).toBe("full");
    expect(page.markdown).toContain("Buy our stuff");
    expect(page.markdown).not.toContain("Proof-of-work challenges explained");
  });

  it("removes what an exclude selector matches before converting", () => {
    const page = pageToMarkdown(article, { excludeSelector: "article" });
    expect(page.extraction).toBe("full");
    expect(page.markdown).not.toContain("crypto.subtle.digest");
    expect(page.markdown).toContain("Buy our stuff");
  });

  it("drops scripts, styles and noscript blocks before converting", () => {
    expect(pageToMarkdown(shell).markdown).toBe("");
    expect(parseStripped(shell).querySelectorAll("script, noscript")).toHaveLength(0);
  });
});
