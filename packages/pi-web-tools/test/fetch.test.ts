import { describe, expect, it } from "vitest";
import { fetchPlain, rewriteUrl, textToMarkdown } from "../fetch.ts";

function makeResponse(body: string, init?: ResponseInit & { contentType?: string }): Response {
  const headers = new Headers(init?.headers);
  if (init?.contentType) headers.set("content-type", init.contentType);
  return new Response(body, { ...init, headers });
}

describe("rewriteUrl", () => {
  it("rewrites GitHub blob to raw", () => {
    expect(rewriteUrl("https://github.com/owner/repo/blob/main/README.md")).toBe(
      "https://raw.githubusercontent.com/owner/repo/main/README.md",
    );
  });

  it("rewrites GitLab blob to raw", () => {
    expect(rewriteUrl("https://gitlab.example.com/group/project/-/blob/main/file.ts")).toBe(
      "https://gitlab.example.com/group/project/-/raw/main/file.ts",
    );
  });

  it("preserves query and hash when rewriting GitLab", () => {
    expect(rewriteUrl("https://gitlab.example.com/group/project/-/blob/main/file.ts?x=1#l10")).toBe(
      "https://gitlab.example.com/group/project/-/raw/main/file.ts?x=1#l10",
    );
  });

  it("preserves non-file URLs", () => {
    expect(rewriteUrl("https://example.com/page")).toBe("https://example.com/page");
  });
});

describe("textToMarkdown", () => {
  it("passes markdown through", () => {
    expect(textToMarkdown("text/markdown", "# Hello")).toBe("# Hello");
  });

  it("passes plain .md files through", () => {
    expect(textToMarkdown("text/plain", "# Hello", "https://example.com/readme.md")).toBe(
      "# Hello",
    );
  });

  it("wraps JSON in a fenced block", () => {
    expect(textToMarkdown("application/json", '{"a":1}')).toBe('```json\n{"a":1}\n```');
  });

  it("uses four backticks when body contains triple backticks", () => {
    expect(textToMarkdown("text/plain", "```")).toBe("````\n```\n````");
  });
});

describe("fetchPlain", () => {
  const okHtml =
    (html: string): typeof fetch =>
    () =>
      Promise.resolve(makeResponse(html, { status: 200, contentType: "text/html" }));

  it("converts HTML to markdown and reports no escalation for normal pages", async () => {
    const html =
      "<!doctype html><html><head><title>Hi</title></head><body><p>Hello</p></body></html>";
    const result = await fetchPlain("https://example.com", { fetch: okHtml(html) });
    expect(result.markdown).toBe("Hello");
    expect(result.title).toBe("Hi");
    expect(result.escalate).toBeUndefined();
  });

  it("throws on non-2xx", async () => {
    const badFetch: typeof fetch = () => Promise.resolve(makeResponse("", { status: 404 }));
    await expect(fetchPlain("https://example.com", { fetch: badFetch })).rejects.toThrow("404");
  });

  it("returns challenge escalation for Anubis", async () => {
    const html = `<html><head><title>Making sure you're not a bot!</title></head><body><div id="anubis_challenge">x</div></body></html>`;
    const result = await fetchPlain("https://example.com", { fetch: okHtml(html) });
    expect(result.escalate).toBe("anubis");
  });

  it("returns shell escalation for a JS-only page", async () => {
    const html = `<html><head><title>App</title><script src="/app.js"></script></head><body><div id="root"></div></body></html>`;
    const result = await fetchPlain("https://example.com", { fetch: okHtml(html) });
    expect(result.escalate).toBe("shell");
  });

  it("converts JSON to fenced code", async () => {
    const fetchImpl: typeof fetch = () =>
      Promise.resolve(
        makeResponse('{"hello":1}', { status: 200, contentType: "application/json" }),
      );
    const result = await fetchPlain("https://example.com/data.json", { fetch: fetchImpl });
    expect(result.markdown).toContain("```json");
    expect(result.markdown).toContain('"hello":1');
  });

  it("throws for binary responses", async () => {
    const fetchImpl: typeof fetch = () =>
      Promise.resolve(makeResponse("xxx", { status: 200, contentType: "image/png" }));
    await expect(fetchPlain("https://example.com/img.png", { fetch: fetchImpl })).rejects.toThrow(
      "not text",
    );
  });

  it("throws when body exceeds cap", async () => {
    const fetchImpl: typeof fetch = () =>
      Promise.resolve(
        makeResponse("x".repeat(6 * 1024 * 1024), { status: 200, contentType: "text/plain" }),
      );
    await expect(fetchPlain("https://example.com", { fetch: fetchImpl })).rejects.toThrow(
      "exceeds",
    );
  });
});
