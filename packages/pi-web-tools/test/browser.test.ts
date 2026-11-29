import { describe, expect, it } from "vitest";
import { WebBrowser } from "../browser.ts";

function fakePage(contentOverTime: string[], signal?: AbortSignal) {
  let idx = 0;
  return {
    url: () => "https://example.com/final",
    title: () => Promise.resolve("Final Title"),
    content: () => Promise.resolve(contentOverTime[idx] ?? contentOverTime.at(-1) ?? ""),
    goto: async () => {
      idx = 0;
    },
    waitForTimeout: async (_ms?: number) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (signal?.aborted) throw new Error("Aborted");
      idx = Math.min(idx + 1, contentOverTime.length - 1);
    },
    waitForSelector: async (_sel?: string) => {},
    waitForLoadState: async () => {},
    screenshot: async () => Buffer.from("png"),
    mainFrame: () => ({ evaluate: async () => {} }),
  };
}

function fakeContext(page: ReturnType<typeof fakePage>) {
  return {
    newPage: async () => page,
    close: async () => {},
  };
}

describe("WebBrowser (fake context)", () => {
  it("renders a page that clears its challenge quickly", async () => {
    const browser = new WebBrowser();
    const page = fakePage([
      `<html><head><title>Challenge</title></head><body><div id="anubis_challenge">x</div></body></html>`,
      `<html><head><title>Done</title></head><body><p>Hello</p></body></html>`,
    ]);
    (browser as any).context = fakeContext(page);
    (browser as any).page = page;

    const result = await browser.render("https://example.com");
    expect(result.title).toBe("Final Title");
    expect(result.html).toContain("Hello");
  });

  it("throws when the challenge never clears", async () => {
    const browser = new WebBrowser();
    const page = fakePage([
      `<html><head><title>Challenge</title></head><body><div id="anubis_challenge">x</div></body></html>`,
    ]);
    (browser as any).context = fakeContext(page);
    (browser as any).page = page;

    await expect(
      browser.render("https://example.com", { timeoutMs: 200, screenshot: true }),
    ).rejects.toThrow("bot challenge");
  });

  it("respects abort signal mid-wait", async () => {
    const browser = new WebBrowser();
    const ctrl = new AbortController();
    const page = fakePage(
      [
        `<html><head><title>Challenge</title></head><body><div id="anubis_challenge">x</div></body></html>`,
      ],
      ctrl.signal,
    );
    (browser as any).context = fakeContext(page);
    (browser as any).page = page;

    setTimeout(() => ctrl.abort(), 75);
    await expect(
      browser.render("https://example.com", { signal: ctrl.signal, timeoutMs: 500 }),
    ).rejects.toThrow("Aborted");
  });

  it("waits for selector after challenge clears", async () => {
    const browser = new WebBrowser();
    let waited = false;
    const page = {
      ...fakePage([
        `<html><head><title>Challenge</title></head><body><div id="anubis_challenge">x</div></body></html>`,
        `<html><head><title>Done</title></head><body><p id="target">Ready</p></body></html>`,
      ]),
      waitForSelector: async (_sel?: string) => {
        waited = true;
      },
    };
    (browser as any).context = fakeContext(page);
    (browser as any).page = page;

    await browser.render("https://example.com", { waitForSelector: "#target" });
    expect(waited).toBe(true);
  });
});
