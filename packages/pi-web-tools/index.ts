import { Type } from "@earendil-works/pi-ai";
import {
  defineTool,
  type AgentToolResult,
  type ExtensionAPI,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { fetchAndConvert } from "./fetch.ts";
import { formatResults, search } from "./search.ts";

function expandedContentLines(result: AgentToolResult<unknown>, theme: Theme): string {
  const content = result.content[0];
  if (content?.type !== "text") return "";
  let text = "";
  for (const line of content.text.split("\n")) {
    text += `\n${theme.fg("dim", line)}`;
  }
  return text;
}

export function renderToolError(
  result: AgentToolResult<unknown>,
  expanded: boolean,
  theme: Theme,
  label: string,
) {
  let text = theme.fg("error", label);
  if (expanded) {
    text += expandedContentLines(result, theme);
  }
  return new Text(text, 0, 0);
}

const webSearchTool = defineTool({
  name: "web_search",
  label: "Web Search",
  description:
    "Search the web using DuckDuckGo Lite and return results as a clean Markdown list. " +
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
    const results = await search(params.query, params.maxResults ?? 10, signal);
    const text = formatResults(results);

    return {
      content: [{ type: "text" as const, text }],
      details: { query: params.query, resultCount: results.length } as const,
    };
  },

  renderCall(args, theme) {
    return new Text(
      theme.fg("toolTitle", theme.bold("web_search ")) + theme.fg("accent", `"${args.query}"`),
      0,
      0,
    );
  },

  renderResult(result, { expanded }, theme) {
    const details = result.details as { query: string; resultCount: number } | undefined;
    if (!details?.query) {
      // A thrown error comes back as an error result: the failure message is
      // the content and details is an empty object.
      return renderToolError(result, expanded, theme, "Search failed");
    }
    let text =
      theme.fg("success", `${details.resultCount} result(s)`) +
      theme.fg("dim", ` for "${details.query}"`);

    if (expanded) {
      const content = result.content[0];
      if (content?.type === "text") {
        for (const line of content.text.split("\n")) {
          text += `\n${theme.fg("dim", line)}`;
        }
      }
    }

    return new Text(text, 0, 0);
  },
});

const webFetchTool = defineTool({
  name: "web_fetch",
  label: "Web Fetch",
  description:
    "Fetch web pages from URLs and convert them to clean Markdown. " +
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
        description: "Custom User-Agent header. Only needed if the site blocks default requests.",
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
    const result = await fetchAndConvert({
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
        truncated: result.truncated?.truncated ?? false,
        fullOutputPath: result.fullOutputPath,
      } as const,
    };
  },

  renderCall(args, theme) {
    return new Text(
      theme.fg("toolTitle", theme.bold("web_fetch ")) + theme.fg("accent", args.url),
      0,
      0,
    );
  },

  renderResult(result, { expanded }, theme) {
    const details = result.details as
      | { url: string; truncated: boolean; fullOutputPath?: string }
      | undefined;

    if (!details?.url) {
      // A thrown error comes back as an error result: the failure message is
      // the content and details is an empty object.
      return renderToolError(result, expanded, theme, "Fetch failed");
    }

    let text = theme.fg("success", "Fetched ") + theme.fg("accent", details.url);

    if (details.truncated) {
      text += theme.fg("warning", " (truncated)");
    }

    if (expanded) {
      text += expandedContentLines(result, theme);
      if (details.fullOutputPath) {
        text += `\n${theme.fg("dim", `Full output: ${details.fullOutputPath}`)}`;
      }
    }

    return new Text(text, 0, 0);
  },
});

export default function (pi: ExtensionAPI) {
  pi.registerTool(webSearchTool);
  pi.registerTool(webFetchTool);
}
