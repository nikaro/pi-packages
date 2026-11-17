import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { renderDigest } from "../render.ts";
import type { PipelineState } from "../runtime.ts";
import { MemoryStore, storePathFor } from "../store.ts";

const MEMORY_SECTION_TAG = "project_memory";

/**
 * Inject the project memory digest into every run's system prompt. The
 * digest rides the structured `sections` option so pi can patch the prompt
 * incrementally as memory grows; when sections are unavailable, the digest
 * is appended to the chained system prompt instead.
 */
export function registerDigestInjection(pi: ExtensionAPI, runtime: PipelineState): void {
  pi.on("before_agent_start", (event, ctx) => {
    if (!ctx.isProjectTrusted()) return;

    const store = MemoryStore.load(storePathFor(ctx.cwd));
    const digest = renderDigest(store, runtime.config);
    if (!digest) return;

    const sections = (
      event.systemPromptOptions as { sections?: Record<string, string> } | undefined
    )?.sections;
    if (sections) {
      sections[MEMORY_SECTION_TAG] = digest;
      return;
    }
    return { systemPrompt: `${event.systemPrompt}\n\n${digest}` };
  });
}
