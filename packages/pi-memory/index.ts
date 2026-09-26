import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerStatusCommand } from "./src/commands/status.ts";
import { registerViewCommand } from "./src/commands/view.ts";
import { registerCompactionHook } from "./src/hooks/compaction-hook.ts";
import { registerCompactionTrigger } from "./src/hooks/compaction-trigger.ts";
import { registerConsolidationTrigger } from "./src/hooks/consolidation-trigger.ts";
import { Runtime } from "./src/runtime.ts";
import { registerRecallTool } from "./src/tools/recall-observation.ts";

export default function observationalMemory(pi: ExtensionAPI) {
  const runtime = new Runtime();

  registerConsolidationTrigger(pi, runtime);
  registerCompactionTrigger(pi, runtime);
  registerCompactionHook(pi, runtime);

  registerStatusCommand(pi, runtime);
  registerViewCommand(pi, runtime);
  registerRecallTool(pi);
}
