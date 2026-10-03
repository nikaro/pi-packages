import { describe, expect, it, vi } from "vitest";

import { registerMemoryCommand } from "../src/commands/memory.ts";
import { Runtime } from "../src/runtime.ts";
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
  const handlers = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
  const registeredNames: string[] = [];
  const pi = {
    registerCommand: vi.fn(
      (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => {
        registeredNames.push(name);
        handlers.set(name, options.handler);
      },
    ),
  };

  const runtime = new Runtime();

  const notifications: { message: string; type?: string }[] = [];
  const ctx = {
    sessionManager: { getBranch: () => entries },
    ui: {
      notify: vi.fn((message: string, type?: string) => notifications.push({ message, type })),
    },
  };

  registerMemoryCommand(pi as never, runtime);
  return {
    registeredNames,
    run: (name: string) => handlers.get(name)!("", ctx as never),
    runtime,
    notifications,
  };
}

describe("memory command", () => {
  it("registers /memory:show, /memory:disable, and /memory:enable", () => {
    const { registeredNames } = setup([]);
    expect(registeredNames).toEqual(["memory:show", "memory:disable", "memory:enable"]);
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

    await run("memory:show");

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

    await run("memory:show");

    expect(notifications[0]?.message).toBe("Nothing in memory yet.");
  });

  it("reports an empty ledger", async () => {
    const { run, notifications } = setup([textCustomMessage("raw-1", "hello")]);

    await run("memory:show");

    expect(notifications[0]?.message).toBe("Nothing in memory yet.");
  });

  it("disable turns memory off and notifies the user", async () => {
    const { run, runtime, notifications } = setup([]);

    await run("memory:disable");

    expect(runtime.userEnabled).toBe(false);
    expect(notifications[0]).toEqual({ message: "Memory disabled", type: "warning" });
  });

  it("enable turns memory back on and notifies the user", async () => {
    const { run, runtime, notifications } = setup([]);

    await run("memory:disable");
    await run("memory:enable");

    expect(runtime.userEnabled).toBe(true);
    expect(notifications[1]).toEqual({ message: "Memory enabled", type: "info" });
  });
});
