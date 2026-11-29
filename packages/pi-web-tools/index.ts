/**
 * pi-web-tools extension: `web_fetch` and `web_search` tools with a Firefox
 * fallback for bot challenges and JavaScript-heavy pages.
 */
import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { fetchPlain } from "./fetch.ts";
import { pageToMarkdown } from "./extract.ts";
import { finalize } from "./result.ts";
import { WebBrowser } from "./browser.ts";
import { duckDuckGoSearch } from "./search.ts";

const webFetchSchema = Type.Object({
  url: Type.String({ description: "URL to fetch", minLength: 1 }),
  render: Type.Optional(
    Type.Union(
      [
        Type.Literal("auto", { description: "Use browser only when plain fetch hits a challenge" }),
        Type.Literal("always", { description: "Always use the browser" }),
        Type.Literal("never", { description: "Never use the browser" }),
      ],
      { default: "always" },
    ),
  ),
  includeSelector: Type.Optional(
    Type.String({ description: "CSS selector for elements to include" }),
  ),
  excludeSelector: Type.Optional(
    Type.String({ description: "CSS selector for elements to exclude" }),
  ),
  waitForSelector: Type.Optional(
    Type.String({ description: "Wait for this selector when rendering" }),
  ),
  screenshot: Type.Optional(
    Type.Boolean({ description: "Capture a screenshot when rendering", default: false }),
  ),
  timeoutMs: Type.Optional(Type.Number({ description: "Timeout in milliseconds", minimum: 1000 })),
  userAgent: Type.Optional(Type.String({ description: "Custom User-Agent string" })),
});

interface WebFetchDetails {
  url: string;
  via: "plain" | "browser";
  extraction: "article" | "full";
  title?: string;
  truncated: boolean;
  fullOutputPath?: string;
}

const webSearchSchema = Type.Object({
  query: Type.String({ description: "Search query", minLength: 1 }),
  maxResults: Type.Optional(
    Type.Number({ description: "Maximum results (1-20)", minimum: 1, maximum: 20, default: 10 }),
  ),
});

export default function webTools(pi: ExtensionAPI): void {
  const browser = new WebBrowser();

  pi.on("session_shutdown", async () => {
    await browser.close();
  });

  pi.registerTool(
    defineTool({
      name: "web_fetch",
      label: "Fetch web page",
      description:
        "Fetch a web page and return its content as Markdown. " +
        "When a page is blocked by bot protection or needs JavaScript, it is re-fetched in Firefox. " +
        "Use includeSelector or excludeSelector to narrow the content.",
      promptSnippet: "Fetch a web page and convert it to Markdown",
      parameters: webFetchSchema,
      async execute(_id, params, signal): Promise<AgentToolResult<WebFetchDetails>> {
        const render = params.render ?? "auto";
        const selectors = {
          includeSelector: params.includeSelector,
          excludeSelector: params.excludeSelector,
        };

        if (render === "never") {
          const result = await fetchPlain(params.url, {
            ...selectors,
            signal,
            timeoutMs: params.timeoutMs,
            userAgent: params.userAgent,
          });
          const final = await finalize(result.markdown);
          return {
            content: [{ type: "text" as const, text: final.markdown }],
            details: {
              url: result.url,
              via: "plain" as const,
              extraction: (result as any).extraction ?? "full",
              title: result.title,
              truncated: final.truncated,
              fullOutputPath: final.fullOutputPath,
            } satisfies WebFetchDetails,
          };
        }

        if (render === "always") {
          const rendered = await browser.render(params.url, {
            signal,
            timeoutMs: params.timeoutMs,
            waitForSelector: params.waitForSelector,
            screenshot: params.screenshot,
          });
          const page = pageToMarkdown(rendered.html, selectors);
          const final = await finalize(page.markdown);
          const content: { type: "text"; text: string }[] = [
            { type: "text" as const, text: final.markdown },
          ];
          if (params.screenshot && rendered.screenshotPng) {
            content.push({
              type: "text" as const,
              text: `[Screenshot captured during fetch]`,
            });
          }
          return {
            content,
            details: {
              url: rendered.url,
              via: "browser" as const,
              extraction: page.extraction,
              title: page.title || rendered.title,
              truncated: final.truncated,
              fullOutputPath: final.fullOutputPath,
            } satisfies WebFetchDetails,
          };
        }

        // render === "auto"
        const plainResult = await fetchPlain(params.url, {
          ...selectors,
          signal,
          timeoutMs: params.timeoutMs,
          userAgent: params.userAgent,
        });

        if (!plainResult.escalate) {
          const final = await finalize(plainResult.markdown);
          return {
            content: [{ type: "text" as const, text: final.markdown }],
            details: {
              url: plainResult.url,
              via: "plain" as const,
              extraction: (plainResult as any).extraction ?? "full",
              title: plainResult.title,
              truncated: final.truncated,
              fullOutputPath: final.fullOutputPath,
            } satisfies WebFetchDetails,
          };
        }

        const rendered = await browser.render(params.url, {
          signal,
          timeoutMs: params.timeoutMs,
          waitForSelector: params.waitForSelector,
          screenshot: params.screenshot,
        });
        const page = pageToMarkdown(rendered.html, selectors);
        const final = await finalize(page.markdown);
        const content: { type: "text"; text: string }[] = [
          { type: "text" as const, text: final.markdown },
        ];
        if (params.screenshot && rendered.screenshotPng) {
          content.push({
            type: "text" as const,
            text: `[Screenshot captured during fetch]`,
          });
        }
        return {
          content,
          details: {
            url: rendered.url,
            via: "browser" as const,
            extraction: page.extraction,
            title: page.title || rendered.title,
            truncated: final.truncated,
            fullOutputPath: final.fullOutputPath,
          } satisfies WebFetchDetails,
        };
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: "web_search",
      label: "Search the web",
      description:
        "Search DuckDuckGo and return a numbered Markdown list of results. " +
        "Each result includes title, URL, and a short snippet.",
      promptSnippet: "Search the web via DuckDuckGo",
      parameters: webSearchSchema,
      async execute(_id, params, signal) {
        const results = await duckDuckGoSearch(params.query, params.maxResults ?? 10, {
          signal,
          browser,
        });

        if (results.length === 0) {
          return {
            content: [{ type: "text" as const, text: "No results found." }],
            details: { query: params.query, count: 0 },
          };
        }

        const lines = results.map((r, i) => `${i + 1}. **${r.title}** — ${r.url}\n   ${r.snippet}`);
        const markdown = lines.join("\n\n");

        return {
          content: [{ type: "text" as const, text: markdown }],
          details: { query: params.query, count: results.length },
        };
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: "session_shutdown",
      label: "Shutdown web tools browser",
      description: "Close the Firefox browser used by web_fetch. Call this when finished browsing.",
      parameters: Type.Object({}),
      async execute() {
        await browser.close();
        return {
          content: [{ type: "text" as const, text: "Browser closed." }],
          details: undefined,
        };
      },
    }),
  );
}
