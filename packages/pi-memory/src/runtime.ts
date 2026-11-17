import { DEFAULTS, type Config } from "./config.ts";

/**
 * Per-session state for the background pipeline. Extension instances are
 * rebound on session replacement, so one instance never serves two sessions
 * and a single in-flight flag is enough.
 */
export class PipelineState {
  config: Config = { ...DEFAULTS };
  /** A consolidation run is in flight; new triggers are skipped until it ends. */
  inFlight = false;
  phase: "observer" | "reflector" | undefined;
  /**
   * Holds the observer back from re-reading a chunk it already found empty,
   * until enough new tokens arrive, the session changes, or the coverage
   * cursor moves.
   */
  observerEmptyBackoff:
    | {
        sessionIdentity: string;
        coverageId: string | undefined;
        tokensAtEmpty: number;
      }
    | undefined;
}
