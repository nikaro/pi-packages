import { existsSync, readFileSync, appendFileSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import { hashId } from "./ids.ts";
import { observationLineTokenCount, estimateStringTokens } from "./tokens.ts";

export const RELEVANCE_VALUES = ["low", "medium", "high", "critical"] as const;
export type Relevance = (typeof RELEVANCE_VALUES)[number];

export const MEMORY_ID_PATTERN = /^[a-f0-9]{12}$/;

export type Observation = {
  id: string;
  content: string;
  timestamp: string;
  relevance: Relevance;
  sourceEntryIds: string[];
  tokenCount: number;
};

export type Reflection = {
  id: string;
  content: string;
  supportingObservationIds: string[];
  tokenCount: number;
};

export type SessionProgress = {
  observedUpToId?: string;
  reflectedUpToId?: string;
};

/**
 * The ledger lines persisted to `<agent-dir>/memory/<project-slug>.jsonl`, one
 * file per project. Every line is a complete record so concurrent sessions can
 * append without read-modify-write races; `at` timestamps each write for debugging.
 *
 * `observation`/`reflection` add records, the two `*Dropped`/`*Promoted`
 * kinds are tombstones, and `progress` holds the per-session coverage
 * cursors (last line per session wins).
 */
export type StoreEntry =
  | { at: string; kind: "observation"; sessionId: string; observation: Observation }
  | { at: string; kind: "reflection"; sessionId: string; reflection: Reflection }
  | { at: string; kind: "observationsDropped"; sessionId: string; observationIds: string[] }
  | {
      at: string;
      kind: "reflectionPromoted";
      sessionId: string;
      reflectionIds: string[];
      agentsMd: string;
    }
  | ({ at: string; kind: "progress"; sessionId: string } & SessionProgress);

export function observationLine(observation: Observation): string {
  return `[${observation.id}] ${observation.timestamp} [${observation.relevance}] ${observation.content}`;
}

export function reflectionLine(reflection: Reflection): string {
  return `[${reflection.id}] ${reflection.content}`;
}

export function makeObservation(args: {
  content: string;
  timestamp: string;
  relevance: Relevance;
  sourceEntryIds: string[];
}): Observation {
  const { content, timestamp, relevance, sourceEntryIds } = args;
  const id = hashId(content);
  return {
    id,
    content,
    timestamp,
    relevance,
    sourceEntryIds,
    tokenCount: observationLineTokenCount({ id, timestamp, relevance, content }),
  };
}

export function makeReflection(args: {
  content: string;
  supportingObservationIds: string[];
}): Reflection {
  const { content, supportingObservationIds } = args;
  const id = hashId(content);
  return { id, content, supportingObservationIds, tokenCount: estimateStringTokens(content) };
}

// ==== Validation ====
// Ledger lines come from a file that other sessions (and older extension
// versions) may have written, so every line is validated on load and invalid
// lines are skipped rather than trusted.

export function isRelevance(value: unknown): value is Relevance {
  return typeof value === "string" && (RELEVANCE_VALUES as readonly string[]).includes(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);
}

function isMemoryId(value: unknown): value is string {
  return typeof value === "string" && MEMORY_ID_PATTERN.test(value);
}

function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

export function isObservation(value: unknown): value is Observation {
  if (!isPlainRecord(value)) return false;
  return (
    isMemoryId(value.id) &&
    isNonEmptyString(value.content) &&
    isNonEmptyString(value.timestamp) &&
    isRelevance(value.relevance) &&
    isNonEmptyStringArray(value.sourceEntryIds) &&
    isTokenCount(value.tokenCount)
  );
}

export function isReflection(value: unknown): value is Reflection {
  if (!isPlainRecord(value)) return false;
  return (
    isMemoryId(value.id) &&
    isNonEmptyString(value.content) &&
    !/[\r\n]/.test(value.content) &&
    isNonEmptyStringArray(value.supportingObservationIds) &&
    isTokenCount(value.tokenCount)
  );
}

function parseStoreEntry(value: unknown): StoreEntry | undefined {
  if (!isPlainRecord(value)) return undefined;
  if (!isIsoTimestamp(value.at) || !isNonEmptyString(value.sessionId)) return undefined;
  const at = value.at;
  const sessionId = value.sessionId;
  switch (value.kind) {
    case "observation": {
      if (!isObservation(value.observation)) return undefined;
      return { at, kind: "observation", sessionId, observation: value.observation };
    }
    case "reflection": {
      if (!isReflection(value.reflection)) return undefined;
      return { at, kind: "reflection", sessionId, reflection: value.reflection };
    }
    case "observationsDropped": {
      if (!isNonEmptyStringArray(value.observationIds)) return undefined;
      return { at, kind: "observationsDropped", sessionId, observationIds: value.observationIds };
    }
    case "reflectionPromoted": {
      if (!isNonEmptyStringArray(value.reflectionIds) || !isNonEmptyString(value.agentsMd))
        return undefined;
      return {
        at,
        kind: "reflectionPromoted",
        sessionId,
        reflectionIds: value.reflectionIds,
        agentsMd: value.agentsMd,
      };
    }
    case "progress": {
      const progress: SessionProgress = {};
      if (isNonEmptyString(value.observedUpToId)) progress.observedUpToId = value.observedUpToId;
      if (isNonEmptyString(value.reflectedUpToId)) progress.reflectedUpToId = value.reflectedUpToId;
      if (!progress.observedUpToId && !progress.reflectedUpToId) return undefined;
      return { at, kind: "progress", sessionId, ...progress };
    }
    default:
      return undefined;
  }
}

// ==== Store ====

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A {@link StoreEntry} without `at` (append stamps the write time itself). */
export type AppendableStoreEntry = DistributiveOmit<StoreEntry, "at">;

export function projectSlug(cwd: string): string {
  return (
    cwd
      .replace(/[\\/]+/g, "-")
      .replace(/^-+/, "")
      .replace(/-+$/, "")
      .replace(/:/g, "_") || "root"
  );
}

export function storePathFor(cwd: string): string {
  return join(getAgentDir(), "memory", `${projectSlug(cwd)}.jsonl`);
}

export function maybeMigrateStore(cwd: string): void {
  const oldPath = join(cwd, CONFIG_DIR_NAME, "memory.jsonl");
  if (!existsSync(oldPath)) return;

  const newPath = storePathFor(cwd);
  if (!existsSync(newPath)) {
    try {
      mkdirSync(dirname(newPath), { recursive: true });
      copyFileSync(oldPath, newPath);
    } catch {
      // Best-effort copy; if it fails there is nothing to clean up.
      return;
    }
  }

  try {
    rmSync(oldPath);
    console.warn(`[pi-memory] removed old store after migration: ${oldPath}`);
  } catch {
    // Leave the old file if the system won't let us delete it.
  }
}

export function loadProjectStore(cwd: string): MemoryStore {
  maybeMigrateStore(cwd);
  return MemoryStore.load(storePathFor(cwd));
}

export class MemoryStore {
  entries: StoreEntry[] = [];
  private droppedIds = new Set<string>();
  private promotedIds = new Set<string>();
  private progressBySession = new Map<string, SessionProgress>();

  constructor(readonly path: string | undefined) {}

  /** Load the project store; an absent or unreadable file yields an empty store. */
  static load(path: string): MemoryStore {
    const store = new MemoryStore(path);
    if (!existsSync(path)) return store;
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch {
      return store;
    }
    store.ingest(raw);
    return store;
  }

  /** Parse ledger text, skipping blank and invalid lines. */
  ingest(raw: string): number {
    let added = 0;
    for (const [index, line] of raw.split("\n").entries()) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        warnInvalidLine(index, "not JSON");
        continue;
      }
      const entry = parseStoreEntry(parsed);
      if (!entry) {
        warnInvalidLine(index, "invalid entry shape");
        continue;
      }
      this.add(entry);
      added++;
    }
    return added;
  }

  private add(entry: StoreEntry): void {
    this.entries.push(entry);
    switch (entry.kind) {
      case "observationsDropped":
        for (const id of entry.observationIds) this.droppedIds.add(id);
        break;
      case "reflectionPromoted":
        for (const id of entry.reflectionIds) this.promotedIds.add(id);
        break;
      case "progress": {
        // Progress lines merge into the session's cursors: a writer can
        // advance one cursor without restating the other.
        const previous = this.progressBySession.get(entry.sessionId) ?? {};
        this.progressBySession.set(entry.sessionId, {
          observedUpToId: entry.observedUpToId ?? previous.observedUpToId,
          reflectedUpToId: entry.reflectedUpToId ?? previous.reflectedUpToId,
        });
        break;
      }
      default:
        break;
    }
  }

  /**
   * Append one record to memory and to the ledger file. File appends go
   * through O_APPEND, so concurrent sessions writing whole lines do not
   * corrupt each other; they may interleave, which projection tolerates.
   */
  append(entry: AppendableStoreEntry): void {
    const full = { ...entry, at: new Date().toISOString() } as StoreEntry;
    this.add(full);
    if (!this.path) return;
    try {
      // A fresh project has no config directory yet.
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, `${JSON.stringify(full)}\n`, "utf8");
    } catch (error) {
      // The in-memory copy still works for this session; surface the write
      // failure so callers can notify instead of silently losing memory.
      throw new Error(
        `memory store write failed (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  /** Observations recorded so far, in record order, deduplicated by id. */
  observations(): Observation[] {
    const byId = new Map<string, Observation>();
    for (const entry of this.entries) {
      if (entry.kind !== "observation") continue;
      const { observation } = entry;
      if (!byId.has(observation.id)) byId.set(observation.id, observation);
    }
    return Array.from(byId.values());
  }

  /** Observations not tombstoned as dropped or already reflected-and-pruned. */
  activeObservations(): Observation[] {
    return this.observations().filter((observation) => !this.droppedIds.has(observation.id));
  }

  /** Reflections recorded so far, in record order, deduplicated by id. */
  reflections(): Reflection[] {
    const byId = new Map<string, Reflection>();
    for (const entry of this.entries) {
      if (entry.kind !== "reflection") continue;
      const { reflection } = entry;
      if (!byId.has(reflection.id)) byId.set(reflection.id, reflection);
    }
    return Array.from(byId.values());
  }

  /** Reflections not yet promoted into AGENTS.md. */
  activeReflections(): Reflection[] {
    return this.reflections().filter((reflection) => !this.promotedIds.has(reflection.id));
  }

  progressFor(sessionId: string): SessionProgress {
    return this.progressBySession.get(sessionId) ?? {};
  }
}

function warnInvalidLine(line: number, reason: string): void {
  console.error(`[pi-memory] store line ${line + 1} skipped: ${reason}`);
}
