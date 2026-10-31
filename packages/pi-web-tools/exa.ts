/**
 * Vendored and trimmed from https://github.com/junnjiee/pi-exa (MIT).
 * Keeps only the hosted Exa MCP client behind the web_search/web_fetch
 * tools. Dropped from upstream: deep search (needs a paid API key), API-key
 * storage and slash commands, the config file, tool-list caching, and the
 * enable/disable machinery. The API key comes from EXA_API_KEY only; the
 * anonymous tier works without one, just rate-limited.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const EXA_MCP_SERVER = "https://mcp.exa.ai/mcp";
const EXA_CONNECT_TIMEOUT_MS = 10_000;
const EXA_CALL_TIMEOUT_MS = 30_000;

export function buildExaMcpUrl(apiKey?: string): URL {
  const url = new URL(EXA_MCP_SERVER);
  url.searchParams.set("tools", "web_search_exa,web_fetch_exa");
  if (apiKey) {
    url.searchParams.set("exaApiKey", apiKey);
  }
  return url;
}

let clientPromise: Promise<Client> | undefined;

function getClient(): Promise<Client> {
  if (!clientPromise) {
    const attempt = (async () => {
      const client = new Client({ name: "pi-web-tools", version: "0.0.0" }, { capabilities: {} });
      await client.connect(
        new StreamableHTTPClientTransport(buildExaMcpUrl(process.env.EXA_API_KEY)),
      );
      return client;
    })();
    // connect() takes no abort signal, so race it against a timer; the
    // orphaned connection attempt is harmless and dies with the process.
    const raced = Promise.race([
      attempt,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Exa MCP connection timed out")), EXA_CONNECT_TIMEOUT_MS),
      ),
    ]);
    clientPromise = raced;
    raced.catch(() => {
      // Clear only if still current, so the next call retries after a
      // failed or timed-out connect.
      if (clientPromise === raced) {
        clientPromise = undefined;
      }
    });
  }
  return clientPromise;
}

export async function closeExa(): Promise<void> {
  const pending = clientPromise;
  clientPromise = undefined;
  const client = await pending?.catch(() => undefined);
  await client?.close();
}

export function extractMcpText(result: unknown): string {
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (c): c is { type: string; text: string } =>
        typeof c === "object" &&
        c !== null &&
        (c as { type?: unknown }).type === "text" &&
        typeof (c as { text?: unknown }).text === "string",
    )
    .map((c) => c.text)
    .join("\n");
}

async function callExaTool(
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<string> {
  const client = await getClient();
  const result = await client.callTool({ name, arguments: args }, undefined, {
    signal,
    timeout: EXA_CALL_TIMEOUT_MS,
  });
  const text = extractMcpText(result);
  if (result.isError || !text) {
    throw new Error(text || `Exa tool ${name} failed`);
  }
  return text;
}

export function exaSearch(
  query: string,
  numResults: number,
  signal?: AbortSignal,
): Promise<string> {
  return callExaTool("web_search_exa", { query, numResults }, signal);
}

export function exaFetch(url: string, signal?: AbortSignal): Promise<string> {
  return callExaTool("web_fetch_exa", { urls: [url] }, signal);
}
