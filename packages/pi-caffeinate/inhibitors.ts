/**
 * Pick the sleep inhibitor for this platform: caffeinate on macOS,
 * systemd-inhibit or caffeinate on Linux.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

export type InhibitMode = "sleep" | "display";

export interface InhibitorCommand {
  command: string;
  args: string[];
}

/** "sleep" keeps the system awake and lets the display blank; "display" keeps both awake. */
export function currentMode(): InhibitMode {
  return process.env.PI_CAFFEINATE_MODE === "sleep" ? "sleep" : "display";
}

/** Find an inhibitor command for this platform, or undefined when none exists. */
export function getInhibitorCommand(mode: InhibitMode): InhibitorCommand | undefined {
  if (process.platform === "darwin") {
    const caffeinatePath = resolveCommand("caffeinate");
    if (caffeinatePath) {
      return parentBoundUnixCommand(caffeinatePath, caffeinateArgs(mode));
    }
    return undefined;
  }
  if (process.platform === "linux") {
    const siPath = resolveCommand("systemd-inhibit");
    if (siPath) {
      return parentBoundUnixCommand(siPath, [
        `--what=${mode === "display" ? "idle:sleep" : "sleep"}`,
        "--who=pi-caffeinate",
        "--why=Pi agent is running",
        "--mode=block",
        "sleep",
        "infinity",
      ]);
    }
    const cPath = resolveCommand("caffeinate");
    if (cPath) return parentBoundUnixCommand(cPath, caffeinateArgs(mode));
  }
  return undefined;
}

/** caffeinate flags: "sleep" keeps the system awake (-ims); "display" also keeps the screen awake (-dimsu). */
export function caffeinateArgs(mode: InhibitMode) {
  return mode === "sleep" ? ["-ims"] : ["-dimsu"];
}

/**
 * Run the inhibitor through a small sh script that watches the pi process
 * and kills the inhibitor if pi dies — so a killed pi cannot leave the
 * machine awake forever.
 */
function parentBoundUnixCommand(command: string, args: string[]): InhibitorCommand {
  return {
    command: "sh",
    args: [
      "-c",
      unixParentBoundScript(),
      "pi-caffeinate-watch",
      String(process.pid),
      command,
      ...args,
    ],
  };
}

/**
 * The watcher script: checks every 5 seconds whether the parent is still
 * alive, and forwards INT/TERM/HUP to the inhibitor.
 */
function unixParentBoundScript() {
  return `parent=$1; shift; "$@" & child=$!; ( while kill -0 "$parent" 2>/dev/null; do sleep 5; done; kill "$child" 2>/dev/null ) & watcher=$!; cleanup() { kill "$watcher" 2>/dev/null; kill "$child" 2>/dev/null; wait "$child" 2>/dev/null; }; trap 'cleanup; exit 0' INT TERM HUP EXIT; wait "$child"; status=$?; kill "$watcher" 2>/dev/null; trap - EXIT; exit "$status"`;
}

/** Find a program on PATH, without spawning a shell. */
function resolveCommand(command: string): string | undefined {
  const searchPath = process.env.PATH ?? "";
  for (const directory of searchPath.split(":")) {
    if (!directory) continue;
    const fullPath = path.join(directory, command);
    if (existsSync(fullPath)) return fullPath;
  }
  return undefined;
}

/** Short label for the status bar. */
export function formatMode(mode: InhibitMode) {
  return mode === "sleep" ? "system-awake" : "display-awake";
}
