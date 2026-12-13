import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "pi-memory-agent-"));
import { describe, expect, it, vi } from "vitest";
import { registerShowCommand } from "../src/commands/show.ts";
import { makeObservation, makeReflection, storePathFor } from "../src/store.ts";

function harness(args: { entries?: string; trusted?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), "pi-memory-show-"));
  if (args.entries) {
    const path = storePathFor(dir);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, args.entries, "utf8");
  }
  const registered: Record<string, { handler: (args: string, ctx: any) => Promise<void> }> = {};
  registerShowCommand({
    registerCommand: (name: string, def: any) => {
      registered[name] = def;
    },
  } as any);
  const ctx = {
    cwd: dir,
    isProjectTrusted: () => args.trusted ?? true,
    ui: { notify: vi.fn() },
  };
  return { handler: (args: string) => registered["memory:show"].handler(args, ctx), ctx };
}

function entryJson(entry: Record<string, unknown>): string {
  return JSON.stringify({ at: "2026-11-17T10:00:00.000Z", sessionId: "s1", ...entry });
}

describe("/memory:show", () => {
  it("reports an empty memory", async () => {
    const h = harness({});
    await h.handler("");
    expect(h.ctx.ui.notify).toHaveBeenCalledWith("Nothing in memory yet.", "info");
  });

  it("renders active memories only", async () => {
    const dropped = makeObservation({
      content: "Dropped note",
      timestamp: "2026-11-17 09:00",
      relevance: "low",
      sourceEntryIds: ["entry-a"],
    });
    const kept = makeObservation({
      content: "Kept note",
      timestamp: "2026-11-17 10:00",
      relevance: "medium",
      sourceEntryIds: ["entry-a"],
    });
    const promoted = makeReflection({
      content: "Promoted reflection",
      supportingObservationIds: ["aaaaaaaaaaaa"],
    });
    const active = makeReflection({
      content: "Staged reflection",
      supportingObservationIds: ["aaaaaaaaaaaa"],
    });
    const h = harness({
      entries: [
        entryJson({ kind: "observation", observation: dropped }),
        entryJson({ kind: "observation", observation: kept }),
        entryJson({ kind: "observationsDropped", observationIds: [dropped.id] }),
        entryJson({ kind: "reflection", reflection: promoted }),
        entryJson({ kind: "reflection", reflection: active }),
        entryJson({
          kind: "reflectionPromoted",
          reflectionIds: [promoted.id],
          agentsMd: "/repo/AGENTS.md",
        }),
      ].join("\n"),
    });

    await h.handler("");

    const text = h.ctx.ui.notify.mock.calls[0][0] as string;
    expect(text).toContain("Staged reflection");
    expect(text).toContain("Kept note");
    expect(text).not.toContain("Dropped note");
    expect(text).not.toContain("Promoted reflection");
  });

  it("warns for untrusted projects", async () => {
    const h = harness({ trusted: false });
    await h.handler("");
    expect(h.ctx.ui.notify).toHaveBeenCalledWith(
      "Project is not trusted; memory is unavailable",
      "warning",
    );
  });
});
