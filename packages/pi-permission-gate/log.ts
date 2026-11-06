import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/** Rotate past 1 MiB, keeping one previous generation as permission.log.1. */
const MAX_LOG_BYTES = 1024 * 1024;

type LogLevel = "info" | "debug";

function debugEnabled(): boolean {
  const v = process.env.PI_PERMISSION_DEBUG;
  return v === "1" || v === "true";
}

/**
 * Append one line to the shared log file. Logging must never break the
 * gate: if writing fails, only the line is lost. Debug lines fall back to
 * console.error so the problem is still visible; info lines stay quiet, so
 * an unwritable log folder cannot spam the screen on every tool call.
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
    // renameSync replaces the previous generation; a missing file or a
    // failed rotation just means the line is appended to the current file
    try {
      if (statSync(file).size > MAX_LOG_BYTES) renameSync(file, `${file}.1`);
    } catch {}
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
 * One logger per extension. Everything lands in the same file,
 * ~/.pi/agent/logs/permission.log; the [source] tag and [level] tell the
 * lines apart.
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
