import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Runtime } from "../runtime.ts";
import type { Entry, Observation, Reflection } from "../session-ledger/types.ts";
import {
  foldLedger,
  observationToSummaryLine,
  reflectionToSummaryLine,
} from "../session-ledger/index.ts";

/**
 * Render the folded ledger the same way the compaction summary does, minus the
 * agent-facing instructions paragraph. Empty sections are omitted entirely.
 */
function renderMemory(reflections: Reflection[], observations: Observation[]): string {
  const parts: string[] = [];
  if (reflections.length > 0)
    parts.push(`## Reflections\n${reflections.map(reflectionToSummaryLine).join("\n")}`);
  if (observations.length > 0)
    parts.push(`## Observations\n${observations.map(observationToSummaryLine).join("\n")}`);
  return parts.join("\n\n");
}

/**
 * Register the /memory commands. `show` displays what the extension currently
 * remembers — the same view the agent receives at compaction time, the folded
 * ledger with dropped observations removed. `enable` and `disable` toggle all
 * memory work for the current session; the state resets on session start.
 */
export function registerMemoryCommand(pi: ExtensionAPI, runtime: Runtime): void {
  pi.registerCommand("memory:show", {
    description: "Show what the memory extension currently remembers",
    handler: async (_args: string, ctx) => {
      const entries = ctx.sessionManager.getBranch() as Entry[];
      const folded = foldLedger(entries);
      const text = renderMemory(folded.reflections, folded.activeObservations);
      ctx.ui.notify(text || "Nothing in memory yet.", "info");
    },
  });

  pi.registerCommand("memory:disable", {
    description:
      "Stop all memory work for this session: consolidation, compaction trigger, and compaction injection",
    handler: async (_args: string, ctx) => {
      runtime.userEnabled = false;
      ctx.ui.notify("Memory disabled", "warning");
    },
  });

  pi.registerCommand("memory:enable", {
    description: "Resume memory work for this session",
    handler: async (_args: string, ctx) => {
      runtime.userEnabled = true;
      ctx.ui.notify("Memory enabled", "info");
    },
  });
}
