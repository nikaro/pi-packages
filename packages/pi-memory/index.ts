import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerCompactionHook } from "./src/hooks/compaction-hook.ts";
import { registerCompactionTrigger } from "./src/hooks/compaction-trigger.ts";
import { registerConsolidationTrigger } from "./src/hooks/consolidation-trigger.ts";
import { Runtime } from "./src/runtime.ts";

export default function memory(pi: ExtensionAPI) {
  const runtime = new Runtime();

  registerConsolidationTrigger(pi, runtime);
  registerCompactionTrigger(pi, runtime);
  registerCompactionHook(pi, runtime);
}
