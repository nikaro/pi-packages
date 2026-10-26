import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_USER_AGENT,
  fetchAndConvert,
  filterHtml,
  isBotChallenge,
  isHtml,
  isTextContent,
  readBody,
  rewriteUrl,
  siteSelectors,
  textToMarkdown,
} from "../fetch.ts";

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve((server.address() as AddressInfo).port);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function serve(contentType: string, body: string): Promise<{ server: Server; url: string }> {
  const server = createServer((_req, res) => {
    res.setHeader("content-type", contentType);
    res.end(body);
  });
  return listen(server).then((port) => ({ server, url: `http://127.0.0.1:${port}/` }));
}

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

  it("strips script, style, noscript, template, iframe, and svg by default", () => {
    const html =
      "<html><body>" +
      "<script>var a = {b:1};</script>" +
      "<style>.x{color:red}</style>" +
      "<noscript>Enable JS</noscript>" +
      "<template><p>tpl</p></template>" +
      "<iframe src='about:blank'></iframe>" +
      "<svg><circle/></svg>" +
      "<p>Content</p>" +
      "</body></html>";
    const result = filterHtml(html);
    expect(result).toContain("Content");
    expect(result).not.toContain("var a");
    expect(result).not.toContain("color:red");
    expect(result).not.toContain("Enable JS");
    expect(result).not.toContain("tpl");
    expect(result).not.toContain("iframe");
    expect(result).not.toContain("circle");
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

describe("rewriteUrl", () => {
  it("rewrites github blob URLs to raw.githubusercontent.com", () => {
    expect(rewriteUrl("https://github.com/owner/repo/blob/main/docs/config.md")).toBe(
      "https://raw.githubusercontent.com/owner/repo/main/docs/config.md",
    );
  });

  it("keeps refs, tags, anchors, and nested paths", () => {
    expect(rewriteUrl("https://github.com/o/r/blob/v1.2.3/pkg/lib.rs#L10")).toBe(
      "https://raw.githubusercontent.com/o/r/v1.2.3/pkg/lib.rs#L10",
    );
  });

  it("rewrites gitlab blob URLs, including nested groups and self-hosted hosts", () => {
    expect(rewriteUrl("https://gitlab.com/group/sub/repo/-/blob/main/README.md")).toBe(
      "https://gitlab.com/group/sub/repo/-/raw/main/README.md",
    );
    expect(rewriteUrl("https://gitlab.example.com/owner/repo/-/blob/main/a/b.txt")).toBe(
      "https://gitlab.example.com/owner/repo/-/raw/main/a/b.txt",
    );
  });

  it("preserves query strings and fragments", () => {
    expect(rewriteUrl("https://gitlab.com/a/b/-/blob/main/f.md?ref_type=heads#L3")).toBe(
      "https://gitlab.com/a/b/-/raw/main/f.md?ref_type=heads#L3",
    );
  });

  it("leaves non-blob URLs unchanged", () => {
    expect(rewriteUrl("https://github.com/owner/repo/tree/main/docs")).toBe(
      "https://github.com/owner/repo/tree/main/docs",
    );
    expect(rewriteUrl("https://example.com/page")).toBe("https://example.com/page");
  });

  it("ignores blob markers inside query parameters", () => {
    const url = "https://example.com/page?ref=https://gitlab.com/a/b/-/blob/main/f";
    expect(rewriteUrl(url)).toBe(url);
  });
});

describe("isTextContent", () => {
  it("accepts text types", () => {
    for (const ct of ["text/plain", "text/markdown", "text/csv; charset=utf-8"]) {
      expect(isTextContent(new Response(null, { headers: { "content-type": ct } }))).toBe(true);
    }
  });

  it("accepts structured text types", () => {
    for (const ct of [
      "application/json",
      "application/xml",
      "application/yaml",
      "application/geo+json",
      "application/atom+xml",
    ]) {
      expect(isTextContent(new Response(null, { headers: { "content-type": ct } }))).toBe(true);
    }
  });

  it("rejects html and binary", () => {
    for (const ct of ["text/html", "application/xhtml+xml", "image/png", "application/pdf"]) {
      expect(isTextContent(new Response(null, { headers: { "content-type": ct } }))).toBe(false);
    }
  });
});

describe("textToMarkdown", () => {
  it("returns markdown content as-is", () => {
    expect(textToMarkdown("text/markdown", "# Title\n")).toBe("# Title\n");
  });

  it("returns text/plain .md files as-is", () => {
    expect(textToMarkdown("text/plain; charset=utf-8", "# Title\n", "https://h/x/README.md")).toBe(
      "# Title\n",
    );
  });

  it("fences structured content with a language hint", () => {
    expect(textToMarkdown("application/json", '{"a":1}')).toBe('```json\n{"a":1}\n```');
    expect(textToMarkdown("text/csv", "a,b\n1,2")).toBe("```csv\na,b\n1,2\n```");
    expect(textToMarkdown("text/plain", "just text")).toBe("```\njust text\n```");
  });

  it("uses a longer fence when the body contains triple backticks", () => {
    expect(textToMarkdown("text/plain", "```\nnested\n```")).toBe("````\n```\nnested\n```\n````");
  });
});

describe("siteSelectors", () => {
  it("returns selectors for known sites", () => {
    const wiki = siteSelectors("https://en.wikipedia.org/wiki/Markdown");
    expect(wiki.includeSelector).toBe("#mw-content-text");
    expect(wiki.excludeSelector).toContain("navbox");

    expect(
      siteSelectors("https://developer.mozilla.org/en-US/docs/Web/JavaScript").includeSelector,
    ).toBe("#content");
    expect(siteSelectors("https://pypi.org/project/requests/").includeSelector).toBe("#content");
  });

  it("matches mobile wikipedia and rejects unknown or out-of-scope pages", () => {
    expect(siteSelectors("https://en.m.wikipedia.org/wiki/X").includeSelector).toBe(
      "#mw-content-text",
    );
    expect(siteSelectors("https://pypi.org/search/?q=x")).toEqual({});
    expect(siteSelectors("https://example.com/")).toEqual({});
  });
});

describe("isBotChallenge", () => {
  it("detects the cf-mitigated header", () => {
    expect(isBotChallenge("challenge", "")).toBe(true);
    expect(isBotChallenge("CHALLENGE", "")).toBe(true);
    expect(isBotChallenge("other", "")).toBe(false);
    expect(isBotChallenge(null, "")).toBe(false);
  });

  it("detects known challenge page markers", () => {
    expect(isBotChallenge(null, "<html><head><title>Just a moment...</title></head></html>")).toBe(
      true,
    );
    expect(isBotChallenge(null, "Please Verify you are human to continue")).toBe(true);
    expect(isBotChallenge(null, '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate">')).toBe(
      true,
    );
    expect(isBotChallenge(null, "<html><body>Normal content</body></html>")).toBe(false);
  });
});

describe("fetchAndConvert", () => {
  it("sends the default product user-agent and honors overrides", async () => {
    let seen: string | undefined;
    const server = createServer((req, res) => {
      seen = req.headers["user-agent"];
      res.setHeader("content-type", "text/html");
      res.end("<html><body><p>ok</p></body></html>");
    });
    const port = await listen(server);
    try {
      await fetchAndConvert({ url: `http://127.0.0.1:${port}/` });
      expect(seen).toBe(DEFAULT_USER_AGENT);
      await fetchAndConvert({ url: `http://127.0.0.1:${port}/`, userAgent: "my-agent/1.0" });
      expect(seen).toBe("my-agent/1.0");
    } finally {
      await close(server);
    }
  });

  it("reports bot-protection challenge pages instead of converting them", async () => {
    const { server, url } = await serve(
      "text/html",
      "<html><head><title>Just a moment...</title></head><body>challenge</body></html>",
    );
    try {
      await expect(fetchAndConvert({ url })).rejects.toThrow(/bot protection/i);
    } finally {
      await close(server);
    }
  });

  it("returns text/plain responses in a code block", async () => {
    const { server, url } = await serve("text/plain; charset=utf-8", "hello raw world");
    try {
      const result = await fetchAndConvert({ url: `${url}file.txt` });
      expect(result.url).toBe(`${url}file.txt`);
      expect(result.markdown).toBe("```\nhello raw world\n```");
    } finally {
      await close(server);
    }
  });

  it("returns text/plain markdown files unwrapped", async () => {
    const { server, url } = await serve("text/plain; charset=utf-8", "# Title\n\nBody");
    try {
      const result = await fetchAndConvert({ url: `${url}README.md` });
      expect(result.markdown).toBe("# Title\n\nBody");
    } finally {
      await close(server);
    }
  });

  it("returns markdown content types as-is", async () => {
    const { server, url } = await serve("text/markdown", "# Only md\n");
    try {
      const result = await fetchAndConvert({ url: `${url}doc` });
      expect(result.markdown).toBe("# Only md\n");
    } finally {
      await close(server);
    }
  });

  it("strips script and style noise from html pages", async () => {
    const { server, url } = await serve(
      "text/html",
      "<html><head><style>.x{}</style></head><body>" +
        "<script>var x = {a:1};</script><p>Real content</p></body></html>",
    );
    try {
      const result = await fetchAndConvert({ url });
      expect(result.markdown).toContain("Real content");
      expect(result.markdown).not.toContain("var x");
    } finally {
      await close(server);
    }
  });

  it("rejects binary content types", async () => {
    const { server, url } = await serve("image/png", "\u0089PNG");
    try {
      await expect(fetchAndConvert({ url })).rejects.toThrow(/not text/i);
    } finally {
      await close(server);
    }
  });
});
