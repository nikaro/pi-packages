import { describe, expect, it, vi } from "vitest";
import { buildExaMcpUrl, extractMcpText } from "../exa.ts";
import { fetchWithFallback } from "../fetch.ts";
import { searchWithFallback, type SearchResult } from "../search.ts";

describe("buildExaMcpUrl", () => {
  it("pins the two default tools", () => {
    const url = buildExaMcpUrl();
    expect(url.origin + url.pathname).toBe("https://mcp.exa.ai/mcp");
    expect(url.searchParams.get("tools")).toBe("web_search_exa,web_fetch_exa");
    expect(url.searchParams.get("exaApiKey")).toBeNull();
  });

  it("passes the API key through when set", () => {
    const url = buildExaMcpUrl("exa-test-key");
    expect(url.searchParams.get("exaApiKey")).toBe("exa-test-key");
  });
});

describe("extractMcpText", () => {
  it("joins text blocks and skips non-text blocks", () => {
    const text = extractMcpText({
      content: [
        { type: "text", text: "first" },
        { type: "image", data: "..." } as never,
        { type: "text", text: "second" },
      ],
    });
    expect(text).toBe("first\nsecond");
  });

  it("returns an empty string when there is no text", () => {
    expect(extractMcpText({ content: [] })).toBe("");
    expect(extractMcpText({})).toBe("");
  });
});

describe("searchWithFallback", () => {
  const ddgResults: SearchResult[] = [
    { position: 1, title: "Example", link: "https://example.com", snippet: "A snippet." },
  ];

  it("uses Exa when it succeeds", async () => {
    const exaSearchFn = vi.fn().mockResolvedValue("exa results");
    const ddgSearchFn = vi.fn();

    const outcome = await searchWithFallback("query", 5, undefined, exaSearchFn, ddgSearchFn);

    expect(outcome).toEqual({ text: "exa results", provider: "exa" });
    expect(exaSearchFn).toHaveBeenCalledWith("query", 5, undefined);
    expect(ddgSearchFn).not.toHaveBeenCalled();
  });

  it("falls back to DuckDuckGo when Exa fails", async () => {
    const exaSearchFn = vi.fn().mockRejectedValue(new Error("429 rate limited"));
    const ddgSearchFn = vi.fn().mockResolvedValue(ddgResults);

    const outcome = await searchWithFallback("query", 5, undefined, exaSearchFn, ddgSearchFn);

    expect(outcome.provider).toBe("duckduckgo");
    expect(outcome.resultCount).toBe(1);
    expect(outcome.text).toContain("https://example.com");
  });

  it("propagates the fallback error when both providers fail", async () => {
    const exaSearchFn = vi.fn().mockRejectedValue(new Error("exa down"));
    const ddgSearchFn = vi.fn().mockRejectedValue(new Error("ddg down"));

    await expect(
      searchWithFallback("query", 5, undefined, exaSearchFn, ddgSearchFn),
    ).rejects.toThrow("ddg down");
  });
});

describe("fetchWithFallback", () => {
  const localResult = { url: "https://example.com", markdown: "local markdown" };

  it("delegates plain fetches to Exa", async () => {
    const exaFetchFn = vi.fn().mockResolvedValue("exa markdown");
    const localFetchFn = vi.fn();

    const outcome = await fetchWithFallback(
      { url: "https://example.com" },
      exaFetchFn,
      localFetchFn,
    );

    expect(outcome).toEqual({
      markdown: "exa markdown",
      url: "https://example.com",
      provider: "exa",
    });
    expect(exaFetchFn).toHaveBeenCalledWith("https://example.com", undefined);
    expect(localFetchFn).not.toHaveBeenCalled();
  });

  it("falls back to the local fetcher when Exa fails", async () => {
    const exaFetchFn = vi.fn().mockRejectedValue(new Error("429 rate limited"));
    const localFetchFn = vi.fn().mockResolvedValue(localResult);

    const outcome = await fetchWithFallback(
      { url: "https://example.com" },
      exaFetchFn,
      localFetchFn,
    );

    expect(outcome).toEqual({ ...localResult, provider: "local" });
  });

  it.each([
    [{ includeSelector: "article" }],
    [{ excludeSelector: "nav" }],
    [{ userAgent: "custom/1.0" }],
    [{ pluginTable: true }],
    [{ pluginStrikethrough: true }],
    [{ strongDelimiter: "__" }],
  ])("skips Exa for customized fetches %o", async (extra) => {
    const exaFetchFn = vi.fn();
    const localFetchFn = vi.fn().mockResolvedValue(localResult);

    const outcome = await fetchWithFallback(
      { url: "https://example.com", ...extra },
      exaFetchFn,
      localFetchFn,
    );

    expect(exaFetchFn).not.toHaveBeenCalled();
    expect(outcome.provider).toBe("local");
  });
});
