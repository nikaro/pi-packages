import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { renderMemoryView } from "../render.ts";
import { MemoryStore, storePathFor } from "../store.ts";

type ShowCtx = {
  cwd: string;
  isProjectTrusted(): boolean;
  ui: { notify(message: string, type?: "warning" | "info" | "error"): void };
};

export function registerShowCommand(pi: ExtensionAPI): void {
  pi.registerCommand("memory:show", {
    description: "Show what the memory extension currently remembers for this project",
    handler: async (_args: string, ctx: ShowCtx) => {
      if (!ctx.isProjectTrusted()) {
        ctx.ui.notify("Project is not trusted; memory is unavailable", "warning");
        return;
      }
      const store = MemoryStore.load(storePathFor(ctx.cwd));
      const text = renderMemoryView(store.activeReflections(), store.activeObservations());
      ctx.ui.notify(text || "Nothing in memory yet.", "info");
    },
  });
}
