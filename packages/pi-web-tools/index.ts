import { Type } from "typebox";
import {
  defineTool,
  type AgentToolResult,
  type ExtensionAPI,
  type KeybindingHints,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { closeExa } from "./exa.ts";
import { fetchWithFallback } from "./fetch.ts";
import { searchWithFallback } from "./search.ts";

function resultText(result: AgentToolResult<unknown>): string {
  const content = result.content[0];
  return content?.type === "text" ? content.text : "";
}

export function renderToolError(
  result: AgentToolResult<unknown>,
  expanded: boolean,
  theme: Theme,
  label: string,
) {
  let text = theme.fg("error", label);
  if (expanded && resultText(result)) {
    text += `\n${resultText(result)}`;
  }
  return new Text(text, 0, 0);
}

/**
 * Collapsed shows a one-line summary plus pi-exa's "(N lines, … to expand)"
 * hint; expanded shows the summary followed by the raw content, like pi-exa.
 */
/**
 * Renders the collapsed/expanded result body. `hints` is the host-injected
 * keybinding formatter from the tool render context.
 */
export function renderResultBody(
  result: AgentToolResult<unknown>,
  expanded: boolean,
  theme: Theme,
  summary: string,
  hints: KeybindingHints,
  suffix?: string,
) {
  const text = resultText(result);
  if (!expanded) {
    const lines = text.split("\n").length;
    const lineWord = lines === 1 ? "line" : "lines";
    const hint = `(${lines} ${lineWord}, ${hints.keyHint("app.tools.expand", "to expand")})`;
    return new Text(summary + theme.fg("muted", ` ${hint}`), 0, 0);
  }
  let out = summary;
  if (text) out += `\n${text}`;
  if (suffix) out += `\n${theme.fg("dim", suffix)}`;
  return new Text(out, 0, 0);
}

const webSearchTool = defineTool({
  name: "web_search",
  label: "Web Search",
  description:
    "Search the web and return results as a clean Markdown list. " +
    "Uses Exa (semantic search with clean highlights; set EXA_API_KEY for higher limits) and falls back to DuckDuckGo Lite when Exa is rate-limited or unreachable. " +
    "Use when the user asks to search, look up, find information, or discover URLs on the internet. " +
    "Also use when the user wants to find documentation, tutorials, news, or verify facts online. " +
    "For lookups that would produce many results, consider delegating to a subagent to keep the main context lean.",
  parameters: Type.Object({
    query: Type.String({
      description: "Search query",
    }),
    maxResults: Type.Optional(
      Type.Integer({
        description: "Number of results to return (1–20, default: 10)",
        minimum: 1,
        maximum: 20,
        default: 10,
      }),
    ),
  }),

  async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
    const outcome = await searchWithFallback(params.query, params.maxResults ?? 10, signal);

    return {
      content: [{ type: "text" as const, text: outcome.text }],
      details: {
        query: params.query,
        provider: outcome.provider,
        resultCount: outcome.resultCount,
      } as const,
    };
  },

  renderCall(args, theme) {
    return new Text(
      theme.fg("toolTitle", theme.bold("web_search ")) + theme.fg("muted", `"${args.query}"`),
      0,
      0,
    );
  },

  renderResult(result, { expanded }, theme, context) {
    const details = result.details as
      | { query: string; provider: string; resultCount?: number }
      | undefined;
    if (!details?.query) {
      // A thrown error comes back as an error result: the failure message is
      // the content and details is an empty object.
      return renderToolError(result, expanded, theme, "Search failed");
    }
    const count =
      details.resultCount !== undefined ? `${details.resultCount} result(s)` : "Results";
    const summary =
      theme.fg("success", count) +
      theme.fg("dim", ` via ${details.provider} for "${details.query}"`);

    return renderResultBody(result, expanded, theme, summary, context);
  },
});

const webFetchTool = defineTool({
  name: "web_fetch",
  label: "Web Fetch",
  description:
    "Fetch web pages from URLs and convert them to clean Markdown. " +
    "Plain fetches go through Exa (clean page content; set EXA_API_KEY for higher limits) and fall back to a local fetch when Exa is rate-limited or unreachable; fetches with custom selectors or headers always use the local fetcher. " +
    "Plain-text, Markdown, JSON, XML, and YAML responses are returned directly in a code block instead. " +
    "GitHub and GitLab file-view URLs are automatically rewritten to their raw-content endpoints. " +
    "Use when the user asks to fetch, download, read, or extract content from a website, web page, or URL. " +
    "Also use when converting HTML to Markdown or when scraping web content. " +
    "Large pages produce large results; consider delegating to a subagent to keep the main context lean.",
  parameters: Type.Object({
    url: Type.String({
      description: "URL to fetch",
    }),
    includeSelector: Type.Optional(
      Type.String({
        description:
          "CSS selector for elements to keep (e.g., 'article', 'main, .content' ). " +
          "If set, only matching elements are included.",
      }),
    ),
    excludeSelector: Type.Optional(
      Type.String({
        description: "CSS selector for elements to remove (e.g., '.ad, nav, footer').",
      }),
    ),
    userAgent: Type.Optional(
      Type.String({
        description: "Custom User-Agent header, overriding the default pi-web-fetch/0.1.",
      }),
    ),
    pluginTable: Type.Optional(
      Type.Boolean({
        description: "Enable table conversion (disabled by default).",
        default: false,
      }),
    ),
    pluginStrikethrough: Type.Optional(
      Type.Boolean({
        description: "Convert <s>, <del>, <strike> to ~~text~~.",
        default: false,
      }),
    ),
    strongDelimiter: Type.Optional(
      Type.String({
        description: "Delimiter for bold text: '**' (default) or '__'.",
        default: "**",
      }),
    ),
  }),

  async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
    const result = await fetchWithFallback({
      url: params.url,
      includeSelector: params.includeSelector,
      excludeSelector: params.excludeSelector,
      userAgent: params.userAgent,
      pluginTable: params.pluginTable,
      pluginStrikethrough: params.pluginStrikethrough,
      strongDelimiter: params.strongDelimiter,
      signal,
    });

    return {
      content: [{ type: "text" as const, text: result.markdown }],
      details: {
        url: result.url,
        provider: result.provider,
        truncated: result.truncated?.truncated ?? false,
        fullOutputPath: result.fullOutputPath,
      } as const,
    };
  },

  renderCall(args, theme) {
    return new Text(
      theme.fg("toolTitle", theme.bold("web_fetch ")) + theme.fg("muted", args.url),
      0,
      0,
    );
  },

  renderResult(result, { expanded }, theme, context) {
    const details = result.details as
      | { url: string; provider: string; truncated: boolean; fullOutputPath?: string }
      | undefined;

    if (!details?.url) {
      // A thrown error comes back as an error result: the failure message is
      // the content and details is an empty object.
      return renderToolError(result, expanded, theme, "Fetch failed");
    }

    let summary =
      theme.fg("success", "Fetched ") +
      theme.fg("accent", details.url) +
      theme.fg("dim", ` via ${details.provider}`);

    if (details.truncated) {
      summary += theme.fg("warning", " (truncated)");
    }

    const suffix = details.fullOutputPath ? `Full output: ${details.fullOutputPath}` : undefined;
    return renderResultBody(result, expanded, theme, summary, context, suffix);
  },
});

export default function (pi: ExtensionAPI) {
  pi.registerTool(webSearchTool);
  pi.registerTool(webFetchTool);
  pi.on("session_shutdown", () => closeExa());
}
