import type {
  AssistantMessageEventStream,
  Context,
  Model,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { streamSimple as compatStreamSimple } from "@earendil-works/pi-ai/compat";

export type WorkerStreamSimple = (
  model: Model<any>,
  context: Context,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream;

/**
 * The parts of Pi's model registry that background workers need. Pi does not
 * put a typed `streamSimple` on the extension-facing object, so we take it as
 * an optional field and fall back to the other ways to reach a stream
 * function when it is missing.
 */
export type StreamableModelRegistry = {
  streamSimple?: WorkerStreamSimple;
  getRegisteredProviderConfig?: (providerId: string) =>
    | {
        api?: string;
        streamSimple?: WorkerStreamSimple;
      }
    | undefined;
};

/**
 * Pick the stream function the background worker passes to `agentLoop`.
 *
 * The fallback `streamSimple` from `@earendil-works/pi-ai/compat` only knows
 * the built-in API ids. A session can run on a custom provider registered
 * through `pi.registerProvider`, and calling compat with that model crashes
 * with "No API provider registered for api: ...". So prefer any stream
 * function the host registry offers, and only fall back to compat when none
 * is available.
 */
export function resolveWorkerStreamSimple(
  model: Model<any>,
  modelRegistry?: StreamableModelRegistry | null,
  override?: WorkerStreamSimple,
): WorkerStreamSimple {
  if (override) return override;

  const registryStream = modelRegistry?.streamSimple;
  if (typeof registryStream === "function") {
    return (nextModel, context, options) =>
      registryStream.call(modelRegistry, nextModel, context, options);
  }

  try {
    const config = modelRegistry?.getRegisteredProviderConfig?.(model.provider);
    const composed = config?.streamSimple;
    if (config?.api === model.api && typeof composed === "function") {
      return composed;
    }
  } catch {
    // A registry that does not implement this method just uses the fallback.
  }

  return compatStreamSimple;
}
