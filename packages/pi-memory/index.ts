import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerPromoteCommand } from "./src/commands/promote.ts";
import { registerShowCommand } from "./src/commands/show.ts";
import { registerDigestInjection } from "./src/hooks/inject.ts";
import { registerObservePipeline } from "./src/hooks/observe.ts";
import { PipelineState } from "./src/runtime.ts";

export default function memory(pi: ExtensionAPI) {
  const runtime = new PipelineState((record) => pi.appendUsage(record));

  registerObservePipeline(pi, runtime);
  registerDigestInjection(pi, runtime);
  registerShowCommand(pi);
  registerPromoteCommand(pi);
}
