import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isBotChallenge, looksLikeJsShell } from "../challenge.ts";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

describe("isBotChallenge", () => {
  it("recognises Anubis by title", () => {
    expect(isBotChallenge(fixture("anubis.html"))).toBe("anubis");
  });

  it("recognises Cloudflare by title and script path", () => {
    expect(isBotChallenge(fixture("cloudflare.html"))).toBe("cloudflare");
  });

  it("recognises DuckDuckGo anomaly by marker", () => {
    expect(isBotChallenge(fixture("ddg-anomaly.html"))).toBe("duckduckgo");
  });

  it("finds no challenge in a normal page", () => {
    expect(isBotChallenge(fixture("article.html"))).toBeUndefined();
    expect(isBotChallenge(fixture("shell.html"))).toBeUndefined();
    expect(isBotChallenge(fixture("ddg-results.html"))).toBeUndefined();
  });
});

describe("looksLikeJsShell", () => {
  it("is true for a page with external scripts and almost no body text", () => {
    expect(looksLikeJsShell(fixture("shell.html"))).toBe(true);
  });

  it("is false for a normal article page", () => {
    expect(looksLikeJsShell(fixture("article.html"))).toBe(false);
  });

  it("is false for a page with no external scripts", () => {
    expect(looksLikeJsShell("<html><body>Hello world</body></html>")).toBe(false);
  });

  it("is false when there is enough body text", () => {
    const html = `<html><head><script src="/x.js"></script></head><body>${"word ".repeat(300)}</body></html>`;
    expect(looksLikeJsShell(html)).toBe(false);
  });
});
