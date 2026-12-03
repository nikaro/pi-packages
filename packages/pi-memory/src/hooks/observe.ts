import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ObserverStreamError, runObserver } from "../agents/observer.ts";
import { observationPoolMetrics, runReflector } from "../agents/reflector.ts";
import { resolveObserverChunkMaxTokens } from "../config.ts";
import { resolveSessionModel, type SessionModel } from "../model-auth.ts";
import { usageRecorder, type PipelineState } from "../runtime.ts";
import { serializeSourceAddressedBranchEntries } from "../serialize.ts";
import { estimateEntryTokens } from "../tokens.ts";
import {
  MemoryStore,
  observationLine,
  reflectionLine,
  storePathFor,
  type Observation,
} from "../store.ts";

type SessionEntry = {
  type: string;
  id?: string;
  message?: unknown;
  content?: unknown;
  summary?: unknown;
};

type ObserveCtx = {
  hasUI: boolean;
  ui?: { notify(message: string, type?: "warning" | "info" | "error"): void };
  model: unknown;
  modelRegistry: any;
  cwd: string;
  sessionManager: {
    getBranch(): unknown;
    getSessionId?(): string | undefined;
    getSessionFile?(): string | undefined;
  };
  isProjectTrusted(): boolean;
};

const SOURCE_ENTRY_TYPES = new Set(["message", "custom_message", "branch_summary"]);

function isSourceEntry(entry: SessionEntry): boolean {
  return SOURCE_ENTRY_TYPES.has(entry.type);
}

function entryIndexForId(entries: SessionEntry[], entryId: string | undefined): number {
  if (!entryId) return -1;
  return entries.findIndex((entry) => entry.id === entryId);
}

/**
 * Estimated source tokens accumulated after the cursor position. This is a
 * raw ~4 chars/token estimate used only for cadence (when to fire a stage),
 * not for budgeting what is sent to a model.
 */
function rawTokensSinceCursor(entries: SessionEntry[], cursorId: string | undefined): number {
  const cursorIndex = entryIndexForId(entries, cursorId);
  let total = 0;
  for (let i = Math.max(0, cursorIndex + 1); i < entries.length; i++) {
    if (isSourceEntry(entries[i])) total += estimateEntryTokens(entries[i]);
  }
  return total;
}

function sessionIdentity(ctx: ObserveCtx): string | undefined {
  try {
    return ctx.sessionManager.getSessionId?.() ?? ctx.sessionManager.getSessionFile?.();
  } catch {
    return undefined;
  }
}

function makeModelResolver(ctx: ObserveCtx): () => Promise<SessionModel | undefined> {
  let cached: SessionModel | undefined;
  return async () => {
    // The session model is already driving the conversation, so its
    // credentials are known to work. Fetch them once per pipeline run and
    // hand them to the background worker loops; if the provider call still
    // fails, per-stage error handling surfaces it.
    cached ??= await resolveSessionModel(ctx);
    return cached;
  };
}

export function registerObservePipeline(pi: ExtensionAPI, runtime: PipelineState): void {
  const launch = (_event: unknown, ctx: ObserveCtx) => {
    void maybeLaunchPipeline(runtime, ctx);
  };
  pi.on("agent_start", launch);
  pi.on("turn_end", launch);
}

/** Launch the pipeline when a stage is due; resolves when the run settles. */
export function maybeLaunchPipeline(
  runtime: PipelineState,
  ctx: ObserveCtx,
): Promise<void> | undefined {
  // An untrusted project gets no background model calls and no store writes.
  if (!ctx.isProjectTrusted()) return;
  if (runtime.inFlight) return;

  const sessionId = sessionIdentity(ctx);
  if (!sessionId) return;

  const store = MemoryStore.load(storePathFor(ctx.cwd));
  const entries = ctx.sessionManager.getBranch() as SessionEntry[];
  const progress = store.progressFor(sessionId);

  const observerDue =
    rawTokensSinceCursor(entries, progress.observedUpToId) >= runtime.config.observeAfterTokens;
  const reflectorDue =
    progress.observedUpToId !== undefined &&
    store.observations().length > 0 &&
    rawTokensSinceCursor(entries, progress.reflectedUpToId) >= runtime.config.reflectAfterTokens;
  if (!observerDue && !reflectorDue) return;

  const pipelineCtx: ObserveCtx = {
    hasUI: ctx.hasUI,
    ui: ctx.ui,
    model: ctx.model,
    modelRegistry: ctx.modelRegistry,
    cwd: ctx.cwd,
    sessionManager: ctx.sessionManager,
    // Trust was already verified at the gate; stages never re-check.
    isProjectTrusted: () => ctx.isProjectTrusted(),
  };

  runtime.inFlight = true;
  return runPipeline(runtime, pipelineCtx, store, entries, sessionId).finally(() => {
    runtime.inFlight = false;
    runtime.phase = undefined;
  });
}

async function runPipeline(
  runtime: PipelineState,
  ctx: ObserveCtx,
  store: MemoryStore,
  entries: SessionEntry[],
  sessionId: string,
): Promise<void> {
  const resolveModel = makeModelResolver(ctx);

  try {
    const observedUpTo = await runObserverStage(
      runtime,
      ctx,
      store,
      entries,
      sessionId,
      resolveModel,
    );
    await runReflectorStage(runtime, ctx, store, sessionId, resolveModel, observedUpTo);
  } catch (error) {
    // Stage errors already notified; this catches wiring-level surprises.
    if (ctx.hasUI)
      ctx.ui?.notify(
        `Memory: pipeline failed: ${error instanceof Error ? error.message : String(error)}`,
        "warning",
      );
  }
}

async function runObserverStage(
  runtime: PipelineState,
  ctx: ObserveCtx,
  store: MemoryStore,
  entries: SessionEntry[],
  sessionId: string,
  resolveModel: () => Promise<SessionModel | undefined>,
): Promise<string | undefined> {
  const progress = store.progressFor(sessionId);
  const tokens = rawTokensSinceCursor(entries, progress.observedUpToId);
  if (tokens < runtime.config.observeAfterTokens) return progress.observedUpToId;

  // After the observer looks at a chunk and finds nothing worth recording,
  // hold it back until enough new tokens arrive, so it does not re-read the
  // same text on every turn. Any of these clears the hold: a different
  // session, a moved coverage cursor, or a fresh batch of source tokens.
  const backoff = runtime.observerEmptyBackoff;
  if (backoff) {
    if (
      sessionId !== backoff.sessionIdentity ||
      progress.observedUpToId !== backoff.coverageId ||
      tokens >= backoff.tokensAtEmpty + runtime.config.observeAfterTokens
    ) {
      runtime.observerEmptyBackoff = undefined;
    } else {
      return progress.observedUpToId;
    }
  }

  const resolved = await resolveModel();
  if (!resolved) return progress.observedUpToId;

  const cursorIndex = entryIndexForId(entries, progress.observedUpToId);
  const backlogEntries = entries.slice(cursorIndex + 1).filter(isSourceEntry);

  // Budget the text that is actually sent to the observer, including source
  // labels and rendered message content. Complete entries are kept intact;
  // only a first entry that cannot fit by itself is represented by a clearly
  // marked head/tail excerpt; the original ledger entry remains untouched.
  const contextWindow = (resolved.model as { contextWindow?: number }).contextWindow;
  const maxChunkTokens = resolveObserverChunkMaxTokens(contextWindow);
  const {
    text: chunk,
    sourceEntryIds,
    estimatedTokens: chunkTokens,
  } = serializeSourceAddressedBranchEntries(backlogEntries, { maxTokens: maxChunkTokens });
  if (!chunk.trim() || sourceEntryIds.length === 0) return progress.observedUpToId;
  const coversUpToId = sourceEntryIds.at(-1);

  const memory = {
    reflections: store.activeReflections(),
    observations: store.activeObservations(),
  };

  runtime.phase = "observer";
  if (ctx.hasUI)
    ctx.ui?.notify(
      `Memory: observer running on ~${chunkTokens.toLocaleString()}-token chunk`,
      "info",
    );

  let observations: Observation[] | undefined;
  try {
    observations = await runObserver({
      model: resolved.model as any,
      apiKey: resolved.apiKey,
      headers: resolved.headers,
      env: resolved.env,
      priorReflections: memory.reflections.map(reflectionLine),
      priorObservations: memory.observations.map(observationLine),
      chunk,
      allowedSourceEntryIds: sourceEntryIds,
      maxTurns: runtime.config.agentMaxTurns,
      maxOutputTokens: runtime.config.agentMaxTokens,
      thinkingLevel: "low",
      modelRegistry: ctx.modelRegistry,
      onUsage: usageRecorder(runtime.appendUsage, "observer"),
    });
  } catch (error) {
    if (error instanceof ObserverStreamError) {
      // A dead stream is a real failure, not an empty result: report it and
      // leave the coverage where it is, so the same chunk is retried later.
      if (ctx.hasUI) ctx.ui?.notify(`Memory: observer failed: ${error.message}`, "warning");
      return progress.observedUpToId;
    }
    throw error;
  }

  if (!observations || observations.length === 0) {
    // A deliberate empty is normal, not a warning. Hold off re-reading the
    // same chunk until new tokens arrive.
    runtime.observerEmptyBackoff = {
      sessionIdentity: sessionId,
      coverageId: progress.observedUpToId,
      tokensAtEmpty: tokens,
    };
    if (ctx.hasUI)
      ctx.ui?.notify(
        "Memory: observer found nothing new in this chunk (coverage unchanged; will retry later)",
        "info",
      );
    return progress.observedUpToId;
  }
  runtime.observerEmptyBackoff = undefined;

  if (!coversUpToId) return progress.observedUpToId;
  for (const observation of observations) {
    store.append({ kind: "observation", sessionId, observation });
  }
  store.append({ kind: "progress", sessionId, observedUpToId: coversUpToId });
  if (ctx.hasUI)
    ctx.ui?.notify(
      `Memory: ${observations.length} observation${observations.length === 1 ? "" : "s"} recorded`,
      "info",
    );
  return coversUpToId;
}

async function runReflectorStage(
  runtime: PipelineState,
  ctx: ObserveCtx,
  store: MemoryStore,
  sessionId: string,
  resolveModel: () => Promise<SessionModel | undefined>,
  observedUpTo: string | undefined,
): Promise<void> {
  const progress = store.progressFor(sessionId);
  const entries = ctx.sessionManager.getBranch() as SessionEntry[];
  if (
    observedUpTo === undefined ||
    store.observations().length === 0 ||
    rawTokensSinceCursor(entries, progress.reflectedUpToId) < runtime.config.reflectAfterTokens
  ) {
    return;
  }

  const resolved = await resolveModel();
  if (!resolved) return;

  const reflections = store.activeReflections();
  const observations = store.activeObservations();
  const metrics = observationPoolMetrics(observations, runtime.config.observationsPoolTargetTokens);

  runtime.phase = "reflector";
  if (ctx.hasUI)
    ctx.ui?.notify(
      `Memory: reflector running (~${observations.length} active observations)`,
      "info",
    );

  const result = await runReflector({
    model: resolved.model as any,
    apiKey: resolved.apiKey,
    headers: resolved.headers,
    env: resolved.env,
    reflections,
    observations,
    maxDropsAllowed: metrics.maxDropsAllowed,
    maxTurns: runtime.config.agentMaxTurns,
    maxOutputTokens: runtime.config.agentMaxTokens,
    thinkingLevel: "low",
    modelRegistry: ctx.modelRegistry,
    onUsage: usageRecorder(runtime.appendUsage, "reflector"),
  });

  for (const reflection of result.reflections) {
    store.append({ kind: "reflection", sessionId, reflection });
  }
  if (result.droppedObservationIds.length > 0) {
    store.append({
      kind: "observationsDropped",
      sessionId,
      observationIds: result.droppedObservationIds,
    });
  }
  store.append({ kind: "progress", sessionId, reflectedUpToId: observedUpTo });

  if (ctx.hasUI && (result.reflections.length > 0 || result.droppedObservationIds.length > 0)) {
    const parts: string[] = [];
    if (result.reflections.length > 0)
      parts.push(
        `${result.reflections.length} reflection${result.reflections.length === 1 ? "" : "s"} recorded`,
      );
    if (result.droppedObservationIds.length > 0)
      parts.push(`${result.droppedObservationIds.length} observations pruned`);
    ctx.ui?.notify(`Memory: ${parts.join(", ")}`, "info");
  }
}
