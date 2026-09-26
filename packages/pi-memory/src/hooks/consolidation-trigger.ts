import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { runDropper } from "../agents/dropper/agent.ts";
import { observationPoolMetrics } from "../agents/dropper/pool.ts";
import { ObserverStreamError, runObserver } from "../agents/observer/agent.ts";
import { runReflector } from "../agents/reflector/agent.ts";
import { resolveObserverChunkMaxTokens } from "../config.ts";
import type { Runtime } from "../runtime.ts";
import { serializeSourceAddressedBranchEntries } from "../serialize.ts";
import {
  OM_OBSERVATIONS_DROPPED,
  OM_OBSERVATIONS_RECORDED,
  OM_REFLECTIONS_RECORDED,
  buildObservationsDroppedData,
  buildObservationsRecordedData,
  buildReflectionsRecordedData,
  earlierCoverageMarkerId,
  foldLedger,
  fullProjection,
  isSourceEntry,
  latestCoverageIndex,
  latestCoverageMarkerId,
  observationToSummaryLine,
  realTokensSinceAnchor,
  rawTokensSinceObservationCoverage,
  rawTokensSinceReflectionCoverage,
  reflectionToSummaryLine,
  type Entry,
  type Observation,
  type Reflection,
  type V3MemoryCustomType,
} from "../session-ledger/index.ts";

type ResolvedModel = {
  model: any;
  apiKey?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  baseUrl?: string;
};

type ConsolidationCtx = {
  hasUI: boolean;
  ui?: { notify: (message: string, type?: "warning" | "info" | "error") => void };
  model: unknown;
  modelRegistry: any;
  getContextUsage?: () => { tokens?: number | null; contextWindow?: number } | undefined;
  sessionManager: {
    getBranch: () => unknown;
    getSessionId?: () => string;
    getSessionFile?: () => string | undefined;
  };
};

type StageOutcome = "continue" | "abort";

type ReflectorStageResult = {
  outcome: StageOutcome;
  sameRunReflections: Reflection[];
  effectiveReflectionCoverageId?: string;
};

function sourceEntriesAfter(entries: Entry[], index: number): Entry[] {
  return entries.slice(index + 1).filter(isSourceEntry);
}

function appendEntry(pi: ExtensionAPI, customType: string, data: unknown): void {
  pi.appendEntry(customType, data);
}

function mergeReflections(existing: Reflection[], additional: Reflection[]): Reflection[] {
  const seen = new Set(existing.map((reflection) => reflection.id));
  const merged = [...existing];
  for (const reflection of additional) {
    if (seen.has(reflection.id)) continue;
    seen.add(reflection.id);
    merged.push(reflection);
  }
  return merged;
}

/**
 * Real current context tokens from the session (provider-reported usage, the
 * same basis the footer percentage uses). Falls back to undefined when the
 * host pi lacks getContextUsage or the count is unknown (e.g. right after a
 * compaction, before the next valid assistant response).
 */
function realContextTokens(ctx: ConsolidationCtx): number | undefined {
  const usage = typeof ctx.getContextUsage === "function" ? ctx.getContextUsage() : undefined;
  const tokens = usage?.tokens;
  return typeof tokens === "number" && Number.isFinite(tokens) ? tokens : undefined;
}

function stageDue(
  entries: Entry[],
  runtime: Runtime,
  currentTokens: number | undefined,
  customType: V3MemoryCustomType,
  rawEstimateFn: (entries: Entry[]) => number,
  threshold: number,
): boolean {
  if (currentTokens !== undefined) {
    const real = realTokensSinceAnchor(entries, customType, currentTokens);
    if (real !== undefined) return real >= threshold;
  }
  // The real delta cannot always be measured: the session may have no usage
  // numbers yet (fresh session, right after a compaction), or the model may
  // have switched mid-session and count tokens differently. Fall back to a raw
  // estimate of the source entries since the last run — it is rough, but it
  // cannot make a stage fire forever or never fire.
  return rawEstimateFn(entries) >= threshold;
}

function anyStageDue(
  entries: Entry[],
  runtime: Runtime,
  currentTokens: number | undefined,
): boolean {
  return (
    stageDue(
      entries,
      runtime,
      currentTokens,
      OM_OBSERVATIONS_RECORDED,
      rawTokensSinceObservationCoverage,
      runtime.config.observeAfterTokens,
    ) ||
    stageDue(
      entries,
      runtime,
      currentTokens,
      OM_REFLECTIONS_RECORDED,
      rawTokensSinceReflectionCoverage,
      runtime.config.reflectAfterTokens,
    )
  );
}

function shouldNotifyWorker(ctx: ConsolidationCtx): boolean {
  return ctx.hasUI;
}

function makeModelResolver(ctx: ConsolidationCtx): () => Promise<ResolvedModel | undefined> {
  let cached: ResolvedModel | undefined;
  return async () => {
    if (!ctx.model) return undefined;
    // The session model is already driving the conversation, so its
    // credentials are known to work. Fetch them once per consolidation run
    // and hand them to the background worker loops; if the provider call
    // still fails, the per-stage error handling surfaces it.
    cached ??= await resolveSessionModelAuth(ctx);
    return cached;
  };
}

async function resolveSessionModelAuth(ctx: ConsolidationCtx): Promise<ResolvedModel> {
  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(ctx.model);
  const model = auth.baseUrl ? { ...(ctx.model as object), baseUrl: auth.baseUrl } : ctx.model;
  return {
    model,
    apiKey: auth.apiKey as string | undefined,
    headers: auth.headers as Record<string, string> | undefined,
    env: auth.env as Record<string, string> | undefined,
    baseUrl: auth.baseUrl as string | undefined,
  };
}

export function registerConsolidationTrigger(pi: ExtensionAPI, runtime: Runtime): void {
  const launch = (_event: unknown, ctx: ConsolidationCtx) => {
    maybeLaunchConsolidation(pi, runtime, ctx);
  };
  pi.on("agent_start", launch);
  pi.on("turn_end", launch);
}

function sessionIdentity(ctx: ConsolidationCtx): string | undefined {
  try {
    return ctx.sessionManager.getSessionId?.() ?? ctx.sessionManager.getSessionFile?.();
  } catch {
    return undefined;
  }
}

function maybeLaunchConsolidation(pi: ExtensionAPI, runtime: Runtime, ctx: ConsolidationCtx): void {
  if (runtime.consolidationInFlight) return;

  const entries = ctx.sessionManager.getBranch() as Entry[];
  if (!anyStageDue(entries, runtime, realContextTokens(ctx))) return;

  const consolidationCtx: ConsolidationCtx = {
    hasUI: ctx.hasUI,
    ui: ctx.ui,
    model: ctx.model,
    modelRegistry: ctx.modelRegistry,
    getContextUsage: ctx.getContextUsage,
    sessionManager: ctx.sessionManager,
  };

  void runtime.launchConsolidationTask(ctx, async () => {
    await runConsolidationPipeline(pi, runtime, consolidationCtx);
  });
}

export async function runConsolidationPipeline(
  pi: ExtensionAPI,
  runtime: Runtime,
  ctx: ConsolidationCtx,
): Promise<void> {
  const resolveModel = makeModelResolver(ctx);

  runtime.consolidationPhase = "observer";
  try {
    const observerOutcome = await runObserverStage(pi, runtime, ctx, resolveModel);
    if (observerOutcome === "abort") return;
  } catch (error) {
    runtime.recordConsolidationStageError(ctx, "observer", error);
    return;
  }

  runtime.consolidationPhase = "reflector";
  let reflectorResult: ReflectorStageResult;
  try {
    reflectorResult = await runReflectorStage(pi, runtime, ctx, resolveModel);
    if (reflectorResult.outcome === "abort") return;
  } catch (error) {
    runtime.recordConsolidationStageError(ctx, "reflector", error);
    return;
  }

  runtime.consolidationPhase = "dropper";
  try {
    await runDropperStage(
      pi,
      runtime,
      ctx,
      resolveModel,
      reflectorResult.sameRunReflections,
      reflectorResult.effectiveReflectionCoverageId,
    );
  } catch (error) {
    runtime.recordConsolidationStageError(ctx, "dropper", error);
  }
}

async function runObserverStage(
  pi: ExtensionAPI,
  runtime: Runtime,
  ctx: ConsolidationCtx,
  resolveModel: () => Promise<ResolvedModel | undefined>,
): Promise<StageOutcome> {
  const entries = ctx.sessionManager.getBranch() as Entry[];
  const currentTokens = realContextTokens(ctx);
  const real =
    currentTokens !== undefined
      ? realTokensSinceAnchor(entries, OM_OBSERVATIONS_RECORDED, currentTokens)
      : undefined;
  const tokens = real !== undefined ? real : rawTokensSinceObservationCoverage(entries); // fall back to a raw estimate when the real count is unavailable
  if (tokens < runtime.config.observeAfterTokens) return "continue";

  const identity = sessionIdentity(ctx);
  const coverageId = latestCoverageMarkerId(entries, OM_OBSERVATIONS_RECORDED);

  // After the observer looks at a chunk and finds nothing worth recording,
  // hold it back until enough new tokens arrive, so it does not re-read the
  // same text on every turn. Any of these clears the hold: a new session, new
  // observations recorded elsewhere, or a fresh batch of source tokens.
  const backoff = runtime.observerEmptyBackoff;
  if (backoff) {
    if (
      identity !== backoff.sessionIdentity ||
      coverageId !== backoff.coverageId ||
      tokens >= backoff.tokensAtEmpty + runtime.config.observeAfterTokens
    ) {
      runtime.observerEmptyBackoff = undefined;
    } else {
      return "continue";
    }
  }

  // Resolve the model before building the chunk: the chunk cap derives
  // from the model's context window.
  const resolved = await resolveModel();
  if (!resolved) return "abort";

  const lastCoverageIdx = latestCoverageIndex(entries, OM_OBSERVATIONS_RECORDED);
  const backlogEntries = sourceEntriesAfter(entries, lastCoverageIdx);

  // Budget the text that is actually sent to the observer, including source
  // labels and rendered message content. Complete entries are kept intact.
  // Only a first entry that cannot fit by itself is represented by a clearly
  // marked head/tail excerpt; the original ledger entry remains untouched.
  const contextWindow = (resolved.model as { contextWindow?: number }).contextWindow;
  const maxChunkTokens = resolveObserverChunkMaxTokens(contextWindow);
  const {
    text: chunk,
    sourceEntryIds,
    estimatedTokens: chunkTokens,
  } = serializeSourceAddressedBranchEntries(backlogEntries, { maxTokens: maxChunkTokens });
  if (!chunk.trim() || sourceEntryIds.length === 0) return "continue";
  const coversUpToId = sourceEntryIds.at(-1);
  if (!coversUpToId) return "continue";

  const memory = fullProjection(entries);
  const priorReflections = memory.reflections.map(reflectionToSummaryLine);
  const priorObservations = memory.observations.map(observationToSummaryLine);

  if (shouldNotifyWorker(ctx))
    ctx.ui?.notify(
      `Observational memory: observer running on ~${chunkTokens.toLocaleString()}-token chunk`,
      "info",
    );

  let observations: Observation[] | undefined;
  try {
    observations = await runObserver({
      model: resolved.model as any,
      apiKey: resolved.apiKey,
      headers: resolved.headers,
      env: resolved.env,
      priorReflections,
      priorObservations,
      chunk,
      allowedSourceEntryIds: sourceEntryIds,
      maxTurns: runtime.config.agentMaxTurns,
      maxOutputTokens: runtime.config.agentMaxTokens,
      thinkingLevel: "low",
      modelRegistry: ctx.modelRegistry,
    });
  } catch (error) {
    if (error instanceof ObserverStreamError) {
      // A dead stream is a real failure, not an empty result: report it and
      // leave the coverage where it is, so the same chunk is retried later.
      runtime.recordConsolidationStageError(ctx, "observer", error);
      return "abort";
    }
    throw error;
  }
  if (!observations || observations.length === 0) {
    // A deliberate empty is normal, not a warning. Hold off re-reading the
    // same chunk until new tokens arrive.
    runtime.observerEmptyBackoff = { sessionIdentity: identity, coverageId, tokensAtEmpty: tokens };
    if (shouldNotifyWorker(ctx))
      ctx.ui?.notify(
        "Observational memory: observer found nothing new in this chunk (coverage unchanged; will retry later)",
        "info",
      );
    return "continue";
  }
  runtime.observerEmptyBackoff = undefined;

  const data = buildObservationsRecordedData(observations, coversUpToId);
  if (!data) return "continue";
  appendEntry(pi, OM_OBSERVATIONS_RECORDED, data);
  if (shouldNotifyWorker(ctx))
    ctx.ui?.notify(
      `Observational memory: ${observations.length} observation${observations.length === 1 ? "" : "s"} recorded`,
      "info",
    );
  return "continue";
}

async function runReflectorStage(
  pi: ExtensionAPI,
  runtime: Runtime,
  ctx: ConsolidationCtx,
  resolveModel: () => Promise<ResolvedModel | undefined>,
): Promise<ReflectorStageResult> {
  const entries = ctx.sessionManager.getBranch() as Entry[];
  const currentTokens = realContextTokens(ctx);
  const real =
    currentTokens !== undefined
      ? realTokensSinceAnchor(entries, OM_REFLECTIONS_RECORDED, currentTokens)
      : undefined;
  const reflectionTokens = real !== undefined ? real : rawTokensSinceReflectionCoverage(entries); // fall back to a raw estimate when the real count is unavailable
  if (reflectionTokens < runtime.config.reflectAfterTokens)
    return { outcome: "continue", sameRunReflections: [] };

  const observationCoverageId = latestCoverageMarkerId(entries, OM_OBSERVATIONS_RECORDED);
  if (!observationCoverageId) return { outcome: "continue", sameRunReflections: [] };

  if (shouldNotifyWorker(ctx))
    ctx.ui?.notify(
      `Observational memory: reflector running (~${reflectionTokens.toLocaleString()} tokens)`,
      "info",
    );
  const resolved = await resolveModel();
  if (!resolved) return { outcome: "abort", sameRunReflections: [] };

  const folded = foldLedger(entries);
  const reflections = await runReflector({
    model: resolved.model as any,
    apiKey: resolved.apiKey,
    headers: resolved.headers,
    env: resolved.env,
    reflections: folded.reflections,
    observations: folded.activeObservations,
    maxTurns: runtime.config.agentMaxTurns,
    maxOutputTokens: runtime.config.agentMaxTokens,
    thinkingLevel: "low",
    modelRegistry: ctx.modelRegistry,
  });
  if (!reflections) return { outcome: "continue", sameRunReflections: [] };

  const data = buildReflectionsRecordedData(reflections, observationCoverageId);
  if (!data) return { outcome: "continue", sameRunReflections: [] };
  appendEntry(pi, OM_REFLECTIONS_RECORDED, data);
  return {
    outcome: "continue",
    sameRunReflections: reflections,
    effectiveReflectionCoverageId: data.coversUpToId,
  };
}

async function runDropperStage(
  pi: ExtensionAPI,
  runtime: Runtime,
  ctx: ConsolidationCtx,
  resolveModel: () => Promise<ResolvedModel | undefined>,
  sameRunReflections: Reflection[],
  sameRunReflectionCoverageId: string | undefined,
): Promise<StageOutcome> {
  if (!sameRunReflectionCoverageId || sameRunReflections.length === 0) {
    return "continue";
  }

  const entries = ctx.sessionManager.getBranch() as Entry[];
  const observationCoverageId = latestCoverageMarkerId(entries, OM_OBSERVATIONS_RECORDED);
  if (!observationCoverageId) return "continue";

  const folded = foldLedger(entries);
  const metrics = observationPoolMetrics(
    folded.activeObservations,
    runtime.config.observationsPoolTargetTokens,
  );
  if (!metrics.ready) {
    return "continue";
  }

  if (shouldNotifyWorker(ctx))
    ctx.ui?.notify(
      `Observational memory: dropper running after reflection — active observation pool ~${metrics.observationTokens.toLocaleString()} / ${metrics.targetTokens.toLocaleString()} target tokens (${Math.round(metrics.fullness * 100).toLocaleString()}%)`,
      "info",
    );
  const resolved = await resolveModel();
  if (!resolved) return "abort";

  const reflectionsForDropper = mergeReflections(folded.reflections, sameRunReflections);
  const droppedIds = await runDropper({
    model: resolved.model as any,
    apiKey: resolved.apiKey,
    headers: resolved.headers,
    env: resolved.env,
    reflections: reflectionsForDropper,
    observations: folded.activeObservations,
    targetTokens: runtime.config.observationsPoolTargetTokens,
    maxTurns: runtime.config.agentMaxTurns,
    maxOutputTokens: runtime.config.agentMaxTokens,
    thinkingLevel: "low",
    modelRegistry: ctx.modelRegistry,
  });
  const coversUpToId = earlierCoverageMarkerId(
    entries,
    observationCoverageId,
    sameRunReflectionCoverageId,
  );
  const data =
    coversUpToId && droppedIds ? buildObservationsDroppedData(droppedIds, coversUpToId) : undefined;
  if (data) appendEntry(pi, OM_OBSERVATIONS_DROPPED, data);
  return "continue";
}
