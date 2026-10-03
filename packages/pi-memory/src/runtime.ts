import { type Config, DEFAULTS } from "./config.ts";

type NotifyLevel = "warning" | "info" | "error";
type Notify = (message: string, type?: NotifyLevel) => void;

type ConsolidationPhase = "observer" | "reflector" | "dropper";

interface LaunchCtx {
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
  /** Session-scoped /memory:enable or /memory:disable override; undefined means disabled (the default). */
  userEnabled: boolean | undefined = undefined;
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

  /** Whether memory work is active: the /memory toggle wins, otherwise memory is off by default. */
  isActive(): boolean {
    return this.userEnabled ?? false;
  }

  launchConsolidationTask(ctx: LaunchCtx, work: () => Promise<void>): Promise<void> {
    this.consolidationInFlight = true;
    this.consolidationPhase = undefined;
    this.lastObserverError = undefined;
    this.lastReflectorError = undefined;
    this.lastDropperError = undefined;
    const promise = (async () => {
      try {
        await work();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (ctx.hasUI && ctx.ui)
          ctx.ui.notify(`Memory: consolidation failed: ${message}`, "warning");
      } finally {
        this.consolidationInFlight = false;
        this.consolidationPhase = undefined;
        this.consolidationPromise = null;
      }
    })();
    this.consolidationPromise = promise;
    return promise;
  }

  recordConsolidationStageError(ctx: LaunchCtx, phase: ConsolidationPhase, error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    if (phase === "observer") this.lastObserverError = message;
    if (phase === "reflector") this.lastReflectorError = message;
    if (phase === "dropper") this.lastDropperError = message;
    if (ctx.hasUI && ctx.ui) ctx.ui.notify(`Memory: ${phase} failed: ${message}`, "warning");
    return message;
  }
}
