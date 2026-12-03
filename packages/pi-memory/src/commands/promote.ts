import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { agentsMdHeadings, insertIntoAgentsMd } from "../agents-md.ts";
import { runRuleRewriter, type RuleProposal } from "../agents/promoter.ts";
import { resolveSessionModel } from "../model-auth.ts";
import { usageRecorder } from "../runtime.ts";
import { MemoryStore, storePathFor, type Reflection } from "../store.ts";

const AGENTS_MD = "AGENTS.md";
const MAX_PREVIEW_CHARS = 4_000;

type PromoteCtx = {
  hasUI: boolean;
  cwd: string;
  model: unknown;
  modelRegistry: any;
  sessionManager: { getSessionId?(): string | undefined; getSessionFile?(): string | undefined };
  isProjectTrusted(): boolean;
  ui: {
    notify(message: string, type?: "warning" | "info" | "error"): void;
    select(title: string, options: string[]): Promise<string | undefined>;
    confirm(title: string, message: string): Promise<boolean>;
    input(title: string, placeholder?: string): Promise<string | undefined>;
  };
};

export function registerPromoteCommand(pi: ExtensionAPI): void {
  pi.registerCommand("memory:promote", {
    description: "Review staged memories and promote the relevant ones into AGENTS.md",
    handler: async (_args: string, ctx: PromoteCtx) => {
      if (!ctx.isProjectTrusted()) {
        ctx.ui.notify("Project is not trusted; memory promotion is unavailable", "warning");
        return;
      }
      if (!ctx.hasUI) {
        ctx.ui.notify("Memory promotion needs an interactive session", "warning");
        return;
      }

      const store = MemoryStore.load(storePathFor(ctx.cwd));
      const reflections = store.activeReflections();
      if (reflections.length === 0) {
        ctx.ui.notify("Nothing in memory to promote yet.", "info");
        return;
      }

      const selected = await selectMemories(ctx, reflections);
      if (!selected || selected.length === 0) return;

      const agentsMdPath = join(ctx.cwd, AGENTS_MD);
      const current = existsSync(agentsMdPath) ? readFileSync(agentsMdPath, "utf8") : "";

      let proposals = await modelProposals(
        ctx,
        selected,
        current,
        usageRecorder((record) => pi.appendUsage(record), "promoter"),
      );
      if (!proposals) proposals = await manualPlacement(ctx, selected, current);
      if (!proposals || proposals.length === 0) return;

      const preview = renderProposalPreview(
        proposals,
        new Map(selected.map((m) => [m.id, m.content])),
      );
      const confirmed = await ctx.ui.confirm(
        `Promote ${selected.length} memor${selected.length === 1 ? "y" : "ies"} into AGENTS.md?`,
        preview.slice(0, MAX_PREVIEW_CHARS),
      );
      if (!confirmed) return;

      const sessionId =
        ctx.sessionManager.getSessionId?.() ?? ctx.sessionManager.getSessionFile?.() ?? "promote";
      const { written, covered } = applyPromotions({ agentsMdPath, proposals, store, sessionId });
      ctx.ui.notify(
        `Memory: ${written} rule${written === 1 ? "" : "s"} added to AGENTS.md${covered > 0 ? `, ${covered} already covered` : ""}`,
        "info",
      );
    },
  });
}

/** Multi-select built on the single-select dialog; returns undefined on cancel. */
async function selectMemories(
  ctx: PromoteCtx,
  reflections: Reflection[],
): Promise<Reflection[] | undefined> {
  const selected: Reflection[] = [];
  const remaining = [...reflections];
  for (;;) {
    const options = [
      ...remaining.map((memory) => `[${memory.id}] ${truncate(memory.content, 70)}`),
      selected.length > 0 ? "Finish selection" : "Cancel",
    ];
    const choice = await ctx.ui.select("Promote which memory into AGENTS.md?", options);
    if (!choice) return undefined;
    if (choice === "Cancel") return undefined;
    if (choice === "Finish selection") return selected;
    const index = remaining.findIndex((memory) => choice.startsWith(`[${memory.id}]`));
    if (index === -1) continue;
    selected.push(...remaining.splice(index, 1));
  }
}

async function modelProposals(
  ctx: PromoteCtx,
  selected: Reflection[],
  currentAgentsMd: string,
  onUsage?: (message: AssistantMessage) => void,
): Promise<RuleProposal[] | undefined> {
  const sessionModel = await resolveSessionModel(ctx).catch(() => undefined);
  if (!sessionModel) return undefined;
  try {
    return await runRuleRewriter({
      model: sessionModel.model,
      apiKey: sessionModel.apiKey,
      headers: sessionModel.headers,
      env: sessionModel.env,
      agentsMd: currentAgentsMd,
      memories: selected,
      maxTurns: 4,
      thinkingLevel: "low",
      modelRegistry: ctx.modelRegistry,
      onUsage,
    });
  } catch (error) {
    ctx.ui.notify(
      `Memory: rule rewrite failed (${error instanceof Error ? error.message : String(error)}); falling back to verbatim rules`,
      "warning",
    );
    return undefined;
  }
}

/** No-model fallback: verbatim reflection text, manually placed. */
async function manualPlacement(
  ctx: PromoteCtx,
  memories: Reflection[],
  currentAgentsMd: string,
): Promise<RuleProposal[] | undefined> {
  const headings = agentsMdHeadings(currentAgentsMd);
  const proposals: RuleProposal[] = [];
  for (const memory of memories) {
    const choice = await ctx.ui.select(`Place: ${truncate(memory.content, 70)}`, [
      ...headings.map((heading) => `Section: ${heading}`),
      "+ New section…",
      "End of file (no section)",
    ]);
    if (!choice) return undefined;
    if (choice === "End of file (no section)") {
      proposals.push({ memoryId: memory.id, rule: memory.content, section: null, covered: false });
      continue;
    }
    if (choice === "+ New section…") {
      const heading = await ctx.ui.input("New section heading:", "Testing");
      if (!heading?.trim()) return undefined;
      proposals.push({
        memoryId: memory.id,
        rule: memory.content,
        section: heading.trim(),
        covered: false,
      });
      continue;
    }
    proposals.push({
      memoryId: memory.id,
      rule: memory.content,
      section: choice.replace(/^Section: /, ""),
      covered: false,
    });
  }
  return proposals;
}

function renderProposalPreview(
  proposals: RuleProposal[],
  contentById: Map<string, string>,
): string {
  const written = new Map<string | null, string[]>();
  const covered: string[] = [];
  for (const proposal of proposals) {
    if (proposal.covered) {
      covered.push(`- [${proposal.memoryId}] ${contentById.get(proposal.memoryId) ?? ""}`);
      continue;
    }
    const key = proposal.section ?? "(end of file)";
    const lines = written.get(key) ?? [];
    lines.push(`- ${proposal.rule}`);
    written.set(key, lines);
  }
  const parts: string[] = [];
  for (const [section, lines] of written) {
    parts.push(`${section === null ? "(end of file)" : `## ${section}`}\n${lines.join("\n")}`);
  }
  if (covered.length > 0) parts.push(`Already in AGENTS.md (no write):\n${covered.join("\n")}`);
  return parts.join("\n\n");
}

/**
 * Apply rule proposals to AGENTS.md (grouped per section, file written once)
 * and tombstone every processed memory — covered ones included, since their
 * meaning now lives in the file.
 */
export function applyPromotions(args: {
  agentsMdPath: string;
  proposals: RuleProposal[];
  store: MemoryStore;
  sessionId: string;
}): { written: number; covered: number } {
  const { agentsMdPath, proposals, store, sessionId } = args;
  const current = existsSync(agentsMdPath) ? readFileSync(agentsMdPath, "utf8") : "";

  const grouped = new Map<string | null, string[]>();
  let covered = 0;
  for (const proposal of proposals) {
    if (proposal.covered) {
      covered++;
      continue;
    }
    const lines = grouped.get(proposal.section) ?? [];
    lines.push(proposal.rule);
    grouped.set(proposal.section, lines);
  }

  let content = current;
  for (const [section, lines] of grouped) {
    content = insertIntoAgentsMd(content, lines, section);
  }
  writeFileSync(agentsMdPath, content, "utf8");

  store.append({
    kind: "reflectionPromoted",
    sessionId,
    reflectionIds: proposals.map((proposal) => proposal.memoryId),
    agentsMd: agentsMdPath,
  });
  return { written: proposals.length - covered, covered };
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
