/**
 * Registers MCP servers per directory tree.
 *
 * Reads `mcp-trees.json` from the pi agent directory (`~/.pi/agent/`), a map of
 * directories to `mcpServers`-shaped objects; see `trees.ts` for the format.
 * On every session start, the servers whose directory contains the session
 * cwd are registered with `pi.registerMcpServer()`, and the ones from
 * previous registrations that no longer apply are removed. Servers defined in
 * any `mcp.json` take precedence over tree servers of the same name, and a
 * missing config file disables all tree servers.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  getAgentDir,
  type ExtensionAPI,
  type McpServerConfig,
} from "@earendil-works/pi-coding-agent";
import { selectTreeServers } from "./trees.ts";

export default function mcpTrees(pi: ExtensionAPI) {
  const configPath = join(getAgentDir(), "mcp-trees.json");
  /** Server configs this extension last registered, to diff the next selection against. */
  const registered = new Map<string, McpServerConfig>();
  let warned: string | undefined;

  const warnOnce = (
    ctx: { ui: { notify: (message: string, type?: "info" | "warning" | "error") => void } },
    message: string,
  ) => {
    if (warned === message) return;
    warned = message;
    ctx.ui.notify(`pi-mcp-trees: ${message}`, "warning");
  };

  pi.on("session_start", (_event, ctx) => {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(configPath, "utf8").replace(/^\uFEFF/, ""));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        // No file: no tree servers. Fall through with an empty selection.
        raw = {};
      } else {
        // A broken file keeps the current registrations; only the parse error is reported.
        warnOnce(ctx, `${configPath}: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
    }

    const { servers, errors } = selectTreeServers(raw, ctx.cwd);
    for (const error of errors) warnOnce(ctx, `${configPath}: ${error}`);

    for (const [name, config] of registered) {
      const want = servers.get(name);
      if (want && JSON.stringify(want) === JSON.stringify(config)) continue;
      pi.unregisterMcpServer(name);
      registered.delete(name);
    }
    for (const [name, config] of servers) {
      if (registered.has(name)) continue;
      try {
        pi.registerMcpServer(name, config);
        registered.set(name, config);
      } catch (error) {
        warnOnce(
          ctx,
          `${configPath}: server "${name}": ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  });
}
