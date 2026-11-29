import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { duckDuckGoSearch } from "../search.ts";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

function makeFetch(body: string, contentType = "text/html"): typeof fetch {
  return () =>
    Promise.resolve(
      new Response(body, {
        status: 200,
        headers: { "content-type": contentType },
      }),
    );
}

describe("duckDuckGoSearch", () => {
  it("parses a saved results page", async () => {
    const results = await duckDuckGoSearch("playwright firefox", 10, {
      fetch: makeFetch(fixture("ddg-results.html")),
    });
    expect(results.length).toBeGreaterThan(0);
    expect(results.length).toBeLessThanOrEqual(10);
    expect(results[0].title).toBeTruthy();
    expect(results[0].url).toBeTruthy();
    expect(results[0].snippet).toBeTruthy();
  });

  it("respects maxResults", async () => {
    const results = await duckDuckGoSearch("playwright firefox", 3, {
      fetch: makeFetch(fixture("ddg-results.html")),
    });
    expect(results.length).toBeLessThanOrEqual(3);
  });

  it("reports blocked on anomaly page", async () => {
    await expect(
      duckDuckGoSearch("test", 10, {
        fetch: makeFetch(fixture("ddg-anomaly.html")),
      }),
    ).rejects.toThrow("blocked");
  });

  it("falls back to browser when challenged", async () => {
    const browser = {
      render: async (_url: string) => ({
        html: fixture("ddg-results.html"),
        url: "https://html.duckduckgo.com/html/?q=test",
        title: "Results",
      }),
    } as any;

    const challengedFetch = () =>
      Promise.resolve(
        new Response(
          `<html><head><title>Making sure you're not a bot!</title></head><body><div id="anubis_challenge">x</div></body></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        ),
      );

    const results = await duckDuckGoSearch("test", 10, {
      fetch: challengedFetch,
      browser: browser as any,
    });
    expect(results.length).toBeGreaterThan(0);
  });
});
