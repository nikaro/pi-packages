/**
 * Keep the machine awake while the agent is working.
 *
 * Starts a sleep inhibitor (caffeinate on macOS, systemd-inhibit or
 * caffeinate on Linux) when an agent run starts, and stops it when the
 * last run ends.
 */
import type { ChildProcess } from "node:child_process";
import process from "node:process";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { startInhibitorProcess, stopInhibitorProcess } from "./inhibitor-process.ts";
import { currentMode, getInhibitorCommand, type InhibitorCommand } from "./inhibitors.ts";

export default function caffeinate(pi: ExtensionAPI) {
  // Generation counters: sessionGen rises on every session start, and each
  // run records the session it belongs to. An agent_end from an older
  // session is ignored, so a replaced session cannot stop the new one's
  // inhibitor.
  let activeRuns = 0;
  let sessionGen = 0;
  let runGen = 0;
  let child: ChildProcess | undefined;
  let command: InhibitorCommand | undefined;
  let sessionCtx: ExtensionContext | undefined;
  let warned: string | undefined;

  function warnOnce(message: string) {
    if (warned === message) return;
    warned = message;
    sessionCtx?.ui.notify(message, "warning");
  }

  function start() {
    if (child) return;
    warned = undefined;
    command = getInhibitorCommand(currentMode());
    if (!command) {
      warnOnce(`pi-caffeinate: no supported sleep inhibitor on ${process.platform}.`);
      return;
    }
    const deactivate = (message: string) => {
      if (!child) return;
      child = undefined;
      command = undefined;
      warnOnce(`pi-caffeinate: ${message}`);
    };
    try {
      child = startInhibitorProcess(
        command,
        (error) => deactivate(error.message),
        (exit) => deactivate(`inhibitor exited unexpectedly (${exit}).`),
      );
    } catch (error) {
      child = undefined;
      command = undefined;
      warnOnce(`pi-caffeinate: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function stop() {
    if (!child) return;
    stopInhibitorProcess(child);
    child = undefined;
    command = undefined;
  }

  pi.on("session_start", (_event, ctx) => {
    // A session_start during an active run means the session was replaced; release the inhibitor.
    sessionGen += 1;
    activeRuns = 0;
    sessionCtx = ctx;
    stop();
  });

  pi.on("agent_start", async (_event, ctx) => {
    activeRuns += 1;
    runGen = sessionGen;
    sessionCtx = ctx;
    start();
  });

  pi.on("agent_end", async (_event, ctx) => {
    if (runGen !== sessionGen) return;
    activeRuns = Math.max(0, activeRuns - 1);
    sessionCtx = ctx;
    // Nested/subagent runs overlap, so only release once the last run ends.
    if (activeRuns === 0) stop();
  });

  pi.on("session_shutdown", async () => {
    activeRuns = 0;
    stop();
    sessionCtx = undefined;
  });
}
