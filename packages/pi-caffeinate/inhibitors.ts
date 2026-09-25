import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

export type InhibitMode = "sleep" | "display";

export interface InhibitorCommand {
  command: string;
  args: string[];
  /** The inhibitor loop watches stdin and releases when it closes (Windows SetThreadExecutionState). */
  releaseOnStdinClose?: boolean;
}

/** "sleep" keeps the system awake and lets the display blank; "display" keeps both awake. */
export function currentMode(): InhibitMode {
  return process.env.PI_CAFFEINATE_MODE === "sleep" ? "sleep" : "display";
}

export function getInhibitorCommand(mode: InhibitMode): InhibitorCommand | undefined {
  if (process.platform === "darwin") {
    const caffeinatePath = resolveCommand("caffeinate");
    if (caffeinatePath) {
      return parentBoundUnixCommand(caffeinatePath, caffeinateArgs(mode));
    }
    return undefined;
  }
  if (process.platform === "linux") {
    const psPath = resolveCommand("powershell.exe");
    if (isWsl() && psPath) return windowsPowerInhibitorCommand(psPath, mode);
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
  if (process.platform === "win32") {
    const psPath = resolveCommand("powershell.exe");
    if (psPath) return windowsPowerInhibitorCommand(psPath, mode);
  }
  return undefined;
}

export function caffeinateArgs(mode: InhibitMode) {
  return mode === "sleep" ? ["-ims"] : ["-dimsu"];
}

/** Runs the inhibitor under a sh wrapper that kills it if the pi process dies, so a SIGKILLed pi cannot leave the machine awake forever. */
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

function unixParentBoundScript() {
  return `parent=$1; shift; "$@" & child=$!; ( while kill -0 "$parent" 2>/dev/null; do sleep 5; done; kill "$child" 2>/dev/null ) & watcher=$!; cleanup() { kill "$watcher" 2>/dev/null; kill "$child" 2>/dev/null; wait "$child" 2>/dev/null; }; trap 'cleanup; exit 0' INT TERM HUP EXIT; wait "$child"; status=$?; kill "$watcher" 2>/dev/null; trap - EXIT; exit "$status"`;
}

function resolveCommand(command: string): string | undefined {
  const searchPath = process.env.PATH ?? "";
  const separator = process.platform === "win32" ? ";" : ":";
  for (const directory of searchPath.split(separator)) {
    if (!directory) continue;
    const fullPath = path.join(directory, command);
    if (existsSync(fullPath)) return fullPath;
  }
  return undefined;
}

function windowsPowerInhibitorCommand(command: string, mode: InhibitMode): InhibitorCommand {
  return {
    command,
    args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", windowsInhibitorScript(mode)],
    releaseOnStdinClose: true,
  };
}

export function windowsInhibitorScript(mode: InhibitMode) {
  const flags = mode === "sleep" ? "0x80000001" : "0x80000003";
  return `$ErrorActionPreference = 'Stop'; Add-Type -Namespace Native -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'; $flags = [uint32]'${flags}'; $release = [uint32]'0x80000000'; $stdin = [Console]::OpenStandardInput(); $buffer = New-Object byte[] 1; $readTask = $stdin.ReadAsync($buffer, 0, 1); try { while ($true) { [Native.Power]::SetThreadExecutionState($flags) | Out-Null; if ($readTask.Wait(30000)) { break } } } finally { [Native.Power]::SetThreadExecutionState($release) | Out-Null }`;
}

function isWsl() {
  try {
    return existsSync("/proc/sys/fs/binfmt_misc/WSLInterop");
  } catch {
    return false;
  }
}

export function formatMode(mode: InhibitMode) {
  return mode === "sleep" ? "system-awake" : "display-awake";
}
