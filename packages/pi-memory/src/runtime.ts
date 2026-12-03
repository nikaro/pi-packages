import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { UsageRecord } from "@earendil-works/pi-coding-agent";
import { DEFAULTS, type Config } from "./config.ts";

/** Delivers one usage record to the session (pi.appendUsage). */
export type UsageSink = (record: UsageRecord) => void;

/**
 * Build the callback worker loops call for every assistant message they
 * produce. Messages without usage (errors, aborts) carry no accounting and
 * are skipped; `note` names the stage for the per-model breakdown in /session.
 */
export function usageRecorder(
  sink: UsageSink | undefined,
  note: string,
): (message: AssistantMessage) => void {
  return (message) => {
    if (!sink || !message.usage) return;
    sink({
      kind: "memory",
      provider: message.provider,
      model: message.model,
      usage: message.usage,
      note,
    });
  };
}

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
  /** Set from pi.appendUsage at registration; stages report worker usage through it. */
  readonly appendUsage: UsageSink | undefined;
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

  constructor(appendUsage?: UsageSink) {
    this.appendUsage = appendUsage;
  }
}
