import { describe, expect, it } from "vitest";
import { filterHtml, isHtml, readBody } from "../fetch.ts";

describe("filterHtml", () => {
  it("extracts matching elements with includeSelector", () => {
    const html = "<html><body><nav>Nav</nav><article>Content</article></body></html>";
    const result = filterHtml(html, "article");
    expect(result).toContain("<article>Content</article>");
    expect(result).not.toContain("<nav>");
  });

  it("removes matching elements with excludeSelector", () => {
    const html = "<html><body><nav>Nav</nav><main>Content</main></body></html>";
    const result = filterHtml(html, undefined, "nav");
    expect(result).toContain("<main>Content</main>");
    expect(result).not.toContain("<nav>Nav</nav>");
  });

  it("returns empty string when includeSelector matches nothing", () => {
    const result = filterHtml("<html><body>Text</body></html>", ".nonexistent");
    expect(result).toBe("");
  });

  it("falls back to full html when no selectors are given", () => {
    const html = "<html><body>Hello</body></html>";
    const result = filterHtml(html);
    expect(result).toContain("Hello");
  });
});

describe("readBody", () => {
  it("returns small bodies intact", async () => {
    const res = new Response("<html><body>Hello</body></html>");
    expect(await readBody(res, 1024)).toContain("Hello");
  });

  it("throws when the body exceeds the cap", async () => {
    const res = new Response("x".repeat(2048));
    await expect(readBody(res, 1024)).rejects.toThrow(/too large/);
  });
});

describe("isHtml", () => {
  it("returns true for text/html", () => {
    const res = new Response(null, { headers: { "content-type": "text/html; charset=utf-8" } });
    expect(isHtml(res)).toBe(true);
  });

  it("returns true for application/xhtml", () => {
    const res = new Response(null, { headers: { "content-type": "application/xhtml+xml" } });
    expect(isHtml(res)).toBe(true);
  });

  it("returns false for JSON", () => {
    const res = new Response(null, { headers: { "content-type": "application/json" } });
    expect(isHtml(res)).toBe(false);
  });
});
