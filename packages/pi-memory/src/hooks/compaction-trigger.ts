import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { rawTokensSinceLastCompaction, type Entry } from "../session-ledger/index.ts";
import type { Runtime } from "../runtime.ts";

export function registerCompactionTrigger(pi: ExtensionAPI, runtime: Runtime): void {
  // Pi emits agent_settled only after retries, automatic compaction, and queued
  // continuation have finished, so retry policy stays owned by Pi.
  pi.on("agent_settled", (_event, ctx) => {
    if (!runtime.isActive()) return;
    if (runtime.compactInFlight) return;

    const entries = ctx.sessionManager?.getBranch?.() as Entry[] | undefined;
    if (!entries) return;
    const progress = rawTokensSinceLastCompaction(entries);
    const threshold = runtime.config.compactAfterTokens;
    if (progress < threshold) return;

    // Copy what we need from ctx now: the deferred work below runs later, and
    // the ctx object may already point at a different session by then.
    const hasUI = ctx.hasUI;
    const ui = ctx.ui;

    if (hasUI)
      ui?.notify(
        `Memory: compaction threshold reached (~${progress.toLocaleString()} estimated source tokens); triggering compaction`,
        "info",
      );

    runtime.compactInFlight = true;
    setTimeout(() => {
      try {
        if (!runtime.isActive()) {
          runtime.compactInFlight = false;
          return;
        }
        if (!ctx.isIdle()) {
          runtime.compactInFlight = false;
          if (hasUI)
            ui?.notify("Memory: compaction deferred — agent became busy before compaction", "info");
          return;
        }
        const currentEntries = ctx.sessionManager?.getBranch?.() as Entry[] | undefined;
        if (!currentEntries) {
          runtime.compactInFlight = false;
          return;
        }
        const currentProgress = rawTokensSinceLastCompaction(currentEntries);
        if (currentProgress < threshold) {
          runtime.compactInFlight = false;
          if (hasUI)
            ui?.notify(
              "Memory: compaction skipped — another compaction already ran before deferred compaction",
              "info",
            );
          return;
        }
        ctx.compact({
          onComplete: () => {
            runtime.compactInFlight = false;
            if (hasUI) ui?.notify("Memory: compaction complete", "info");
          },
          onError: (error: { message: string }) => {
            runtime.compactInFlight = false;
            if (error.message === "Compaction cancelled") {
              // We already notified the user with the real reason before returning { cancel: true }.
              return;
            }
            if (hasUI) ui?.notify(`Memory: ${error.message}`, "error");
          },
        });
      } catch (error) {
        runtime.compactInFlight = false;
        const msg = error instanceof Error ? error.message : String(error);
        if (hasUI) ui?.notify(`Memory: compact threw: ${msg}`, "error");
      }
    }, 0);
  });
}
