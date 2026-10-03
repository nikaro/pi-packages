import type {
  ExtensionAPI,
  ExtensionContext,
  SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";

import type { Runtime } from "../runtime.ts";
import { buildCompactionProjection, renderSummary, type Entry } from "../session-ledger/index.ts";

export function registerCompactionHook(pi: ExtensionAPI, runtime: Runtime): void {
  pi.on(
    "session_before_compact",
    async (event: SessionBeforeCompactEvent, ctx: ExtensionContext) => {
      // While disabled, stay silent: Pi writes its own compaction summary and
      // memory ledger entries are not folded in (accepted data-loss risk).
      if (!runtime.isActive()) return;
      if (runtime.compactHookInFlight) {
        if (ctx.hasUI) {
          ctx.ui.notify(
            "Memory: another compaction is already in progress; cancelling duplicate",
            "warning",
          );
        }
        return { cancel: true };
      }

      runtime.compactHookInFlight = true;
      try {
        const { preparation, branchEntries } = event;
        const { firstKeptEntryId, tokensBefore } = preparation;
        const projection = buildCompactionProjection(branchEntries as Entry[], firstKeptEntryId, {
          observationsPoolMaxTokens: runtime.config.observationsPoolMaxTokens,
        });
        const summary = renderSummary(projection.reflections, projection.observations);
        if (summary.length === 0) {
          // No memory to inject: return nothing and let Pi write its own
          // summary of the entries that are about to be cut.
          return;
        }

        return {
          compaction: {
            summary,
            firstKeptEntryId,
            tokensBefore,
            details: projection.details,
          },
        };
      } finally {
        runtime.compactHookInFlight = false;
      }
    },
  );
}
