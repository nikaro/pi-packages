import { type ChildProcess, spawn } from "node:child_process";
import type { InhibitorCommand } from "./inhibitors.ts";

export function startInhibitorProcess(
  command: InhibitorCommand,
  onError: (error: Error) => void,
  onUnexpectedExit: (description: string) => void,
): ChildProcess {
  const child = spawn(command.command, command.args, {
    detached: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.once("error", onError);
  child.once("exit", (code, signal) => onUnexpectedExit(formatExit(code, signal)));
  return child;
}

export function stopInhibitorProcess(child: ChildProcess) {
  child.removeAllListeners("exit");
  child.removeAllListeners("error");
  if (child.killed) return;
  child.kill("SIGTERM");
}

function formatExit(code: number | null, signal: NodeJS.Signals | null) {
  if (signal) return `signal ${signal}`;
  return `code ${code ?? "unknown"}`;
}
