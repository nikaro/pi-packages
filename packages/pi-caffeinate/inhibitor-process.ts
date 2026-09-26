/** Start and stop the inhibitor process. */
import { type ChildProcess, spawn } from "node:child_process";
import type { InhibitorCommand } from "./inhibitors.ts";

/** Spawn the inhibitor, reporting failures and unexpected exits through the callbacks. */
export function startInhibitorProcess(
  command: InhibitorCommand,
  onError: (error: Error) => void,
  onUnexpectedExit: (description: string) => void,
): ChildProcess {
  const child = spawn(command.command, command.args, {
    detached: false,
    stdio: ["ignore", "ignore", "ignore"],
  });
  child.once("error", onError);
  child.once("exit", (code, signal) => onUnexpectedExit(formatExit(code, signal)));
  return child;
}

/**
 * Stop the inhibitor. The exit listener is removed first, so a planned
 * stop is not reported as an unexpected exit.
 */
export function stopInhibitorProcess(child: ChildProcess) {
  child.removeAllListeners("exit");
  if (child.killed) return;
  child.kill("SIGTERM");
}

/** Human-readable exit description for the "exited unexpectedly" warning. */
function formatExit(code: number | null, signal: NodeJS.Signals | null) {
  if (signal) return `signal ${signal}`;
  return `code ${code ?? "unknown"}`;
}
