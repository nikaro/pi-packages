import { type Config, DEFAULTS } from "./config.ts";

type NotifyLevel = "warning" | "info" | "error";
type Notify = (message: string, type?: NotifyLevel) => void;

export type ConsolidationPhase = "observer" | "reflector" | "dropper";

export interface LaunchCtx {
  hasUI: boolean;
  ui?: { notify: Notify };
}

/**
 * Shared state for the memory hooks: which background run is currently in
 * flight, the last error per phase, and the hold that keeps the observer from
 * re-reading a chunk it already found empty.
 *
 * The last-error fields exist for the tests and for debugging from a debug
 * console; users see failures through the UI warnings instead.
 */
export class Runtime {
  config: Config = { ...DEFAULTS };
  consolidationInFlight = false;
  consolidationPromise: Promise<void> | null = null;
  consolidationPhase: ConsolidationPhase | undefined;
  compactInFlight = false;
  compactHookInFlight = false;
  lastObserverError: string | undefined;
  lastReflectorError: string | undefined;
  lastDropperError: string | undefined;
  /** Holds the observer back from re-reading a chunk it already found empty, until enough new tokens arrive. */
  observerEmptyBackoff:
    | {
        sessionIdentity: string | undefined;
        coverageId: string | undefined;
        tokensAtEmpty: number;
      }
    | undefined;

  launchConsolidationTask(ctx: LaunchCtx, work: () => Promise<void>): Promise<void> {
    this.consolidationInFlight = true;
    this.consolidationPhase = undefined;
    this.lastObserverError = undefined;
    this.lastReflectorError = undefined;
    this.lastDropperError = undefined;
    const promise = this.launchTrackedTask(ctx, "consolidation", work, () => {
      this.consolidationInFlight = false;
      this.consolidationPhase = undefined;
      if (this.consolidationPromise === promise) this.consolidationPromise = null;
    });
    this.consolidationPromise = promise;
    return promise;
  }

  recordConsolidationStageError(ctx: LaunchCtx, phase: ConsolidationPhase, error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    if (phase === "observer") this.lastObserverError = message;
    if (phase === "reflector") this.lastReflectorError = message;
    if (phase === "dropper") this.lastDropperError = message;
    if (ctx.hasUI && ctx.ui)
      ctx.ui.notify(`Observational memory: ${phase} failed: ${message}`, "warning");
    return message;
  }

  private launchTrackedTask(
    ctx: LaunchCtx,
    label: string,
    work: () => Promise<void>,
    onFinally: (error: string | undefined) => void,
  ): Promise<void> {
    const hasUI = ctx.hasUI;
    const ui = ctx.ui;
    return (async () => {
      let errorMessage: string | undefined;
      try {
        await work();
      } catch (error) {
        errorMessage = error instanceof Error ? error.message : String(error);
        if (hasUI && ui)
          ui.notify(`Observational memory: ${label} failed: ${errorMessage}`, "warning");
      } finally {
        onFinally(errorMessage);
      }
    })();
  }
}
