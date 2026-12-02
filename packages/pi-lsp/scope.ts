export interface SessionScope {
  run<T>(
    caller: AbortSignal | undefined,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T>;
  close(): Promise<unknown[]> | undefined;
}

/**
 * Tracks a session's in-flight tool calls so session shutdown can abort and
 * await all of them. Calls started after close begins are rejected.
 */
export function createSessionScope(): SessionScope {
  const calls = new Map<AbortController, Promise<unknown>>();
  let closing: Promise<unknown[]> | undefined;

  return {
    run<T>(
      caller: AbortSignal | undefined,
      operation: (signal: AbortSignal) => Promise<T>,
    ): Promise<T> {
      if (closing) return Promise.reject(new Error("LSP session is closing; request aborted."));
      const controller = new AbortController();
      const abort = () => controller.abort(new Error("LSP request aborted."));
      caller?.addEventListener("abort", abort, { once: true });
      if (caller?.aborted) abort();
      const done = operation(controller.signal)
        .then((result) => {
          controller.signal.throwIfAborted();
          return result;
        })
        .finally(() => {
          caller?.removeEventListener("abort", abort);
          calls.delete(controller);
        });
      calls.set(controller, done);
      return done;
    },

    close() {
      closing ??= Promise.allSettled(calls.values());
      for (const controller of calls.keys()) {
        controller.abort(new Error("LSP session is closing; request aborted."));
      }
      return closing;
    },
  };
}
