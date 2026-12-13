import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";
import {
  storePathFor,
  MemoryStore,
  makeObservation,
  makeReflection,
  projectSlug,
  maybeMigrateStore,
} from "../src/store.ts";

process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "pi-memory-agent-"));

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pi-memory-store-"));
  path = join(dir, "memory.jsonl");
});

function observationA() {
  return makeObservation({
    content: "User prefers pnpm over npm",
    timestamp: "2026-11-17 10:00",
    relevance: "high",
    sourceEntryIds: ["aaaaaaaaaaaa"],
  });
}

function observationB() {
  return makeObservation({
    content: "Build fails on cold cache",
    timestamp: "2026-11-17 10:05",
    relevance: "medium",
    sourceEntryIds: ["bbbbbbbbbbbb"],
  });
}

function reflectionR() {
  return makeReflection({
    content: "The project uses pnpm for all package management",
    supportingObservationIds: [observationA().id],
  });
}

describe("projectSlug", () => {
  it("turns a path into a filesystem-safe slug", () => {
    expect(projectSlug("/repo")).toBe("repo");
    expect(projectSlug("/home/user/my-project")).toBe("home-user-my-project");
  });
});

describe("storePathFor", () => {
  it("places the ledger in the global memory directory", () => {
    expect(storePathFor("/repo")).toBe(
      join(process.env.PI_CODING_AGENT_DIR!, "memory", "repo.jsonl"),
    );
  });
});

describe("MemoryStore.append", () => {
  it("writes one JSON line per entry and reloads identical state", () => {
    const store = new MemoryStore(path);
    store.append({ kind: "observation", sessionId: "s1", observation: observationA() });
    store.append({ kind: "progress", sessionId: "s1", observedUpToId: "entry-1" });

    const lines = readFileSync(path, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();

    const reloaded = MemoryStore.load(path);
    expect(reloaded.observations()).toHaveLength(1);
    expect(reloaded.observations()[0].content).toBe("User prefers pnpm over npm");
    expect(reloaded.progressFor("s1").observedUpToId).toBe("entry-1");
  });

  it("keeps working in memory when the file write fails", () => {
    // The parent path is a regular file, so neither mkdir nor append can win.
    writeFileSync(join(dir, "blocker"), "not a directory", "utf8");
    const store = new MemoryStore(join(dir, "blocker", "memory.jsonl"));
    expect(() =>
      store.append({ kind: "observation", sessionId: "s1", observation: observationA() }),
    ).toThrow(/memory store write failed/);
    expect(store.observations()).toHaveLength(1);
  });

  it("creates the config directory on first write", () => {
    const store = new MemoryStore(path);
    store.append({ kind: "observation", sessionId: "s1", observation: observationA() });
    expect(existsSync(path)).toBe(true);
  });

  it("stamps every line with an ISO at timestamp", () => {
    const store = new MemoryStore(path);
    store.append({ kind: "observation", sessionId: "s1", observation: observationA() });
    const line = JSON.parse(readFileSync(path, "utf8").trim()) as { at: string };
    expect(Number.isNaN(Date.parse(line.at))).toBe(false);
  });
});

describe("MemoryStore.load", () => {
  it("returns an empty store for a missing file", () => {
    const store = MemoryStore.load(join(dir, "absent.jsonl"));
    expect(store.entries).toHaveLength(0);
    expect(existsSync(join(dir, "absent.jsonl"))).toBe(false);
  });

  it("skips blank and invalid lines without losing valid ones", () => {
    const good = {
      at: "2026-11-17T10:00:00.000Z",
      kind: "observation",
      sessionId: "s1",
      observation: observationA(),
    };
    const badKind = { ...good, kind: "nonsense" };
    const badJson = "{not json";
    writeFileSync(
      path,
      `${JSON.stringify(good)}\n\n${badJson}\n${JSON.stringify(badKind)}\n`,
      "utf8",
    );

    const store = MemoryStore.load(path);
    expect(store.observations()).toHaveLength(1);
  });

  it("rejects malformed observations and reflections", () => {
    const badObservation = {
      at: "2026-11-17T10:00:00.000Z",
      kind: "observation",
      sessionId: "s1",
      observation: {
        id: "zzzz",
        content: "",
        timestamp: "",
        relevance: "high",
        sourceEntryIds: [],
      },
    };
    const badReflection = {
      at: "2026-11-17T10:00:00.000Z",
      kind: "reflection",
      sessionId: "s1",
      reflection: {
        id: "zzzz",
        content: "two\nlines",
        supportingObservationIds: ["a"],
        tokenCount: 1,
      },
    };
    writeFileSync(
      path,
      `${JSON.stringify(badObservation)}\n${JSON.stringify(badReflection)}\n`,
      "utf8",
    );
    const store = MemoryStore.load(path);
    expect(store.observations()).toHaveLength(0);
    expect(store.reflections()).toHaveLength(0);
  });
});

describe("projection", () => {
  it("deduplicates observations and reflections by id, first record wins", () => {
    const store = new MemoryStore(path);
    const a = observationA();
    const aAgain = { ...a, relevance: "low" as const };
    store.append({ kind: "observation", sessionId: "s1", observation: a });
    store.append({ kind: "observation", sessionId: "s2", observation: aAgain });

    expect(store.observations()).toHaveLength(1);
    expect(store.observations()[0].relevance).toBe("high");
  });

  it("filters dropped observations from the active pool only", () => {
    const store = new MemoryStore(path);
    const a = observationA();
    const b = observationB();
    store.append({ kind: "observation", sessionId: "s1", observation: a });
    store.append({ kind: "observation", sessionId: "s1", observation: b });
    store.append({ kind: "observationsDropped", sessionId: "s1", observationIds: [a.id] });

    expect(store.observations()).toHaveLength(2);
    expect(store.activeObservations().map((o) => o.id)).toEqual([b.id]);
  });

  it("filters promoted reflections from the active pool only", () => {
    const store = new MemoryStore(path);
    const r = reflectionR();
    const r2 = makeReflection({
      content: "Tests run through vitest at the repo root",
      supportingObservationIds: [observationB().id],
    });
    store.append({ kind: "reflection", sessionId: "s1", reflection: r });
    store.append({ kind: "reflection", sessionId: "s1", reflection: r2 });
    store.append({
      kind: "reflectionPromoted",
      sessionId: "s1",
      reflectionIds: [r.id],
      agentsMd: "/repo/AGENTS.md",
    });

    expect(store.reflections()).toHaveLength(2);
    expect(store.activeReflections().map((x) => x.id)).toEqual([r2.id]);
  });
});

describe("progressFor", () => {
  it("returns the last progress line per session", () => {
    const store = new MemoryStore(path);
    store.append({ kind: "progress", sessionId: "s1", observedUpToId: "e1" });
    store.append({
      kind: "progress",
      sessionId: "s1",
      observedUpToId: "e2",
      reflectedUpToId: "e1",
    });
    store.append({ kind: "progress", sessionId: "s2", observedUpToId: "e9" });

    expect(store.progressFor("s1")).toEqual({ observedUpToId: "e2", reflectedUpToId: "e1" });
    expect(store.progressFor("s2")).toEqual({ observedUpToId: "e9" });
    expect(store.progressFor("s3")).toEqual({});
  });

  it("merges cursors when a later line only advances one", () => {
    const store = new MemoryStore(path);
    store.append({
      kind: "progress",
      sessionId: "s1",
      observedUpToId: "e2",
      reflectedUpToId: "e1",
    });
    store.append({ kind: "progress", sessionId: "s1", observedUpToId: "e3" });

    expect(store.progressFor("s1")).toEqual({ observedUpToId: "e3", reflectedUpToId: "e1" });
  });

  it("does not merge across sessions", () => {
    const store = new MemoryStore(path);
    store.append({
      kind: "progress",
      sessionId: "s1",
      observedUpToId: "e1",
      reflectedUpToId: "e1",
    });
    store.append({ kind: "progress", sessionId: "s2", observedUpToId: "e2" });

    expect(store.progressFor("s1")).toEqual({ observedUpToId: "e1", reflectedUpToId: "e1" });
    expect(store.progressFor("s2")).toEqual({ observedUpToId: "e2" });
  });
});

describe("maybeMigrateStore", () => {
  it("copies an existing old project store to the global location and removes the old file", () => {
    const oldDir = mkdtempSync(join(tmpdir(), "pi-memory-migrate-"));
    const oldPath = join(oldDir, CONFIG_DIR_NAME, "memory.jsonl");
    mkdirSync(dirname(oldPath), { recursive: true });
    const line = JSON.stringify({
      at: "2026-01-01T00:00:00.000Z",
      kind: "observation",
      sessionId: "s1",
      observation: makeObservation({
        content: "Legacy note",
        timestamp: "2026-11-17 10:00",
        relevance: "medium",
        sourceEntryIds: ["entry-a"],
      }),
    });
    const original = `${line}\n`;
    writeFileSync(oldPath, original, "utf8");

    maybeMigrateStore(oldDir);

    const newPath = storePathFor(oldDir);
    expect(existsSync(newPath)).toBe(true);
    expect(readFileSync(newPath, "utf8")).toBe(original);
    expect(existsSync(oldPath)).toBe(false);
  });

  it("does nothing when the old store does not exist", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-memory-no-migrate-"));
    maybeMigrateStore(dir);
    expect(existsSync(storePathFor(dir))).toBe(false);
  });

  it("removes the old store when the new one already exists", () => {
    const oldDir = mkdtempSync(join(tmpdir(), "pi-memory-migrate-skip-"));
    const oldPath = join(oldDir, CONFIG_DIR_NAME, "memory.jsonl");
    mkdirSync(dirname(oldPath), { recursive: true });
    writeFileSync(oldPath, "old", "utf8");

    const newPath = storePathFor(oldDir);
    mkdirSync(dirname(newPath), { recursive: true });
    writeFileSync(newPath, "new", "utf8");

    maybeMigrateStore(oldDir);
    expect(readFileSync(newPath, "utf8")).toBe("new");
    expect(existsSync(oldPath)).toBe(false);
  });
});
