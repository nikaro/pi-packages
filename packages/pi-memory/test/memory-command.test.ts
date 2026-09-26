import { describe, expect, it, vi } from "vitest";

import { registerMemoryCommand } from "../src/commands/memory.ts";
import {
  observation,
  observationsDroppedEntry,
  observationsRecordedEntry,
  reflection,
  reflectionsRecordedEntry,
  textCustomMessage,
  type TestEntry,
} from "./fixtures/session.ts";

function setup(entries: TestEntry[]) {
  let handler: ((args: string, ctx: unknown) => Promise<void>) | undefined;
  const pi = {
    registerCommand: vi.fn((name: string, options: { handler: typeof handler }) => {
      expect(name).toBe("memory");
      handler = options.handler;
    }),
  };

  const notifications: { message: string; type?: string }[] = [];
  const ctx = {
    sessionManager: { getBranch: () => entries },
    ui: {
      notify: vi.fn((message: string, type?: string) => notifications.push({ message, type })),
    },
  };

  registerMemoryCommand(pi as never);
  return {
    run: () => handler!("", ctx as never),
    notifications,
  };
}

describe("memory command", () => {
  it("registers as /memory", () => {
    const { run } = setup([]);
    expect(run).toBeTypeOf("function");
  });

  it("shows reflections and observations", async () => {
    const { run, notifications } = setup([
      textCustomMessage("raw-1", "hello"),
      observationsRecordedEntry("om-obs-1", {
        observations: [
          observation("aaaaaaaaaaaa", { content: "Work started", relevance: "medium" }),
        ],
        coversUpToId: "raw-1",
      }),
      reflectionsRecordedEntry("om-ref-1", {
        reflections: [reflection("bbbbbbbbbbbb", ["aaaaaaaaaaaa"], { content: "Work matters" })],
        coversUpToId: "raw-1",
      }),
    ]);

    await run();

    expect(notifications[0]?.type).toBe("info");
    expect(notifications[0]?.message).toContain("## Reflections");
    expect(notifications[0]?.message).toContain("[bbbbbbbbbbbb] Work matters");
    expect(notifications[0]?.message).toContain("## Observations");
    expect(notifications[0]?.message).toContain("[aaaaaaaaaaaa]");
    expect(notifications[0]?.message).toContain("Work started");
  });

  it("hides dropped observations", async () => {
    const { run, notifications } = setup([
      textCustomMessage("raw-1", "hello"),
      observationsRecordedEntry("om-obs-1", {
        observations: [
          observation("aaaaaaaaaaaa", { content: "Work started", relevance: "medium" }),
        ],
        coversUpToId: "raw-1",
      }),
      observationsDroppedEntry("om-drop-1", {
        observationIds: ["aaaaaaaaaaaa"],
        coversUpToId: "om-obs-1",
      }),
    ]);

    await run();

    expect(notifications[0]?.message).toBe("Nothing in memory yet.");
  });

  it("reports an empty ledger", async () => {
    const { run, notifications } = setup([textCustomMessage("raw-1", "hello")]);

    await run();

    expect(notifications[0]?.message).toBe("Nothing in memory yet.");
  });
});
