import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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
 * Register `/memory`: show what the extension currently remembers. This is the
 * same view the agent receives at compaction time — the folded ledger with
 * dropped observations removed.
 */
export function registerMemoryCommand(pi: ExtensionAPI): void {
  pi.registerCommand("memory", {
    description: "Show what the memory extension currently remembers",
    handler: async (_args: string, ctx) => {
      const entries = ctx.sessionManager.getBranch() as Entry[];
      const folded = foldLedger(entries);
      const text = renderMemory(folded.reflections, folded.activeObservations);
      ctx.ui.notify(text || "Nothing in memory yet.", "info");
    },
  });
}
