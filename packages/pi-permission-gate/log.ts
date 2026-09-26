import { appendFileSync, chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

type LogLevel = "info" | "debug";

function debugEnabled(): boolean {
  const v = process.env.PI_PERMISSION_DEBUG;
  return v === "1" || v === "true";
}

/**
 * Best-effort append; logging must never break the caller. A write failure
 * is fatal only to the log line, so the debug path falls back to
 * console.error while the info path stays silent — an unwritable log dir
 * must not spam the TUI on every gated call.
 */
function appendLog(
  source: string,
  level: LogLevel,
  args: unknown[],
  onError: (args: unknown[]) => void,
): void {
  const ts = new Date().toISOString();
  const line = `[${ts}] [${source}] [${level}] ${args
    .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
    .join(" ")}\n`;
  try {
    const dir = join(getAgentDir(), "logs");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "permission.log");
    appendFileSync(file, line);
    chmodSync(file, 0o600);
  } catch {
    onError(args);
  }
}

export interface Logger {
  /** Always-on `[info]` trail. */
  info(...args: unknown[]): void;
  /** `[debug]` tracing, opt-in via PI_PERMISSION_DEBUG. */
  debug(...args: unknown[]): void;
}

/**
 * One logger per extension, all writing `~/.pi/agent/logs/permission.log`;
 * the `[source]` tag and `[level]` tell lines apart.
 */
export function createLogger(source: string): Logger {
  return {
    info: (...args) => appendLog(source, "info", args, () => {}),
    debug: (...args) => {
      if (!debugEnabled()) return;
      appendLog(source, "debug", args, (a) => console.error(`[${source}]`, ...a));
    },
  };
}
