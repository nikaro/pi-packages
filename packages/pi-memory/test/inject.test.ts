import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "pi-memory-agent-"));
import { describe, expect, it } from "vitest";
import { registerDigestInjection } from "../src/hooks/inject.ts";
import { renderDigest, renderMemoryView } from "../src/render.ts";
import { PipelineState } from "../src/runtime.ts";
import { MemoryStore, makeObservation, makeReflection, storePathFor } from "../src/store.ts";

function observation(
  content: string,
  relevance: "low" | "medium" | "high" | "critical" = "medium",
) {
  return makeObservation({
    content,
    timestamp: "2026-11-17 10:00",
    relevance,
    sourceEntryIds: ["entry-a"],
  });
}

function storeWith(lines: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "pi-memory-render-"));
  const path = storePathFor(dir);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.join("\n"), "utf8");
  return MemoryStore.load(path);
}

function entryJson(entry: Record<string, unknown>): string {
  return JSON.stringify({ at: "2026-11-17T10:00:00.000Z", sessionId: "s1", ...entry });
}

describe("renderDigest", () => {
  it("returns an empty string for an empty store", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-memory-render-"));
    expect(renderDigest(MemoryStore.load(storePathFor(dir)), { digestMaxTokens: 3_000 })).toBe("");
  });

  it("renders reflections and observations under the header", () => {
    const store = storeWith([
      entryJson({ kind: "observation", observation: observation("User prefers pnpm over npm") }),
      entryJson({
        kind: "reflection",
        reflection: makeReflection({
          content: "The project uses pnpm for all package management",
          supportingObservationIds: ["aaaaaaaaaaaa"],
        }),
      }),
    ]);

    const digest = renderDigest(store, { digestMaxTokens: 3_000 });

    expect(digest).toContain("condensed memories from this project's past sessions");
    expect(digest).toContain("## Reflections");
    expect(digest).toContain("The project uses pnpm for all package management");
    expect(digest).toContain("## Observations");
    expect(digest).toContain("User prefers pnpm over npm");
  });

  it("excludes dropped observations and promoted reflections", () => {
    const dropped = observation("Dropped note");
    const kept = observation("Kept note");
    const promoted = makeReflection({
      content: "Promoted into AGENTS.md",
      supportingObservationIds: ["aaaaaaaaaaaa"],
    });
    const active = makeReflection({
      content: "Still staging",
      supportingObservationIds: ["aaaaaaaaaaaa"],
    });
    const store = storeWith([
      entryJson({ kind: "observation", observation: dropped }),
      entryJson({ kind: "observation", observation: kept }),
      entryJson({
        kind: "observationsDropped",
        observationIds: [dropped.id],
      }),
      entryJson({ kind: "reflection", reflection: promoted }),
      entryJson({ kind: "reflection", reflection: active }),
      entryJson({
        kind: "reflectionPromoted",
        reflectionIds: [promoted.id],
        agentsMd: "/repo/AGENTS.md",
      }),
    ]);

    const digest = renderDigest(store, { digestMaxTokens: 3_000 });

    expect(digest).toContain("Kept note");
    expect(digest).toContain("Still staging");
    expect(digest).not.toContain("Dropped note");
    expect(digest).not.toContain("Promoted into AGENTS.md");
  });

  it("caps observations by budget, keeping the most recent", () => {
    const observations = Array.from({ length: 30 }, (_, i) =>
      observation(`Observation number ${i} with some padding text to give it weight`),
    );
    const store = new MemoryStore(undefined);
    for (const o of observations)
      store.append({ kind: "observation", sessionId: "s1", observation: o });

    const digest = renderDigest(store, { digestMaxTokens: 300 });

    expect(digest).toContain("Observation number 29");
    expect(digest).not.toContain("Observation number 0 with");
    // Whole digest respects the budget (4 chars/token estimate + header).
    expect(digest.length).toBeLessThanOrEqual(300 * 4 + 400);
  });

  it("keeps the header even when the budget only fits reflections", () => {
    const store = new MemoryStore(undefined);
    store.append({
      kind: "reflection",
      sessionId: "s1",
      reflection: makeReflection({
        content: "Small durable fact",
        supportingObservationIds: ["aaaaaaaaaaaa"],
      }),
    });

    const digest = renderDigest(store, { digestMaxTokens: 200 });
    expect(digest).toContain("Small durable fact");
  });
});

describe("renderMemoryView", () => {
  it("renders both sections or an empty string", () => {
    expect(renderMemoryView([], [])).toBe("");
    const text = renderMemoryView(
      [
        makeReflection({
          content: "A reflection",
          supportingObservationIds: ["aaaaaaaaaaaa"],
        }),
      ],
      [observation("An observation")],
    );
    expect(text).toContain("A reflection");
    expect(text).toContain("An observation");
  });
});

describe("registerDigestInjection", () => {
  function harness(args: { trusted: boolean; withSections: boolean }) {
    const dir = mkdtempSync(join(tmpdir(), "pi-memory-inject-"));
    const path = storePathFor(dir);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      entryJson({ kind: "observation", observation: observation("Injectable memory") }),
      "utf8",
    );
    const handlers: Record<string, (event: any, ctx: any) => unknown> = {};
    const pi = {
      on: (name: string, cb: (event: any, ctx: any) => unknown) => {
        handlers[name] = cb;
      },
    };
    registerDigestInjection(pi as any, new PipelineState());
    const sections: Record<string, string> = {};
    const event = {
      systemPrompt: "BASE PROMPT",
      systemPromptOptions: args.withSections ? { sections } : undefined,
    };
    const ctx = {
      cwd: dir,
      isProjectTrusted: () => args.trusted,
    };
    return {
      run: () => handlers.before_agent_start(event, ctx),
      sections,
      event,
    };
  }

  it("writes the digest into the structured sections", () => {
    const h = harness({ trusted: true, withSections: true });
    h.run();
    expect(h.sections.project_memory).toContain("Injectable memory");
  });

  it("appends to the system prompt when sections are unavailable", () => {
    const h = harness({ trusted: true, withSections: false });
    const result = h.run() as { systemPrompt: string } | undefined;
    expect(result?.systemPrompt).toContain("BASE PROMPT");
    expect(result?.systemPrompt).toContain("Injectable memory");
  });

  it("does nothing for untrusted projects", () => {
    const h = harness({ trusted: false, withSections: true });
    expect(h.run()).toBeUndefined();
    expect(h.sections.project_memory).toBeUndefined();
  });

  it("does nothing when the store is empty", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-memory-inject-"));
    const handlers: Record<string, (event: any, ctx: any) => unknown> = {};
    const pi = {
      on: (name: string, cb: (event: any, ctx: any) => unknown) => {
        handlers[name] = cb;
      },
    };
    registerDigestInjection(pi as any, new PipelineState());
    const sections: Record<string, string> = {};
    const result = handlers.before_agent_start(
      { systemPrompt: "BASE", systemPromptOptions: { sections } },
      { cwd: dir, isProjectTrusted: () => true },
    );
    expect(result).toBeUndefined();
    expect(sections.project_memory).toBeUndefined();
  });
});
