import { describe, expect, it } from "vitest";
import { createSessionScope } from "../scope.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("createSessionScope", () => {
  it("runs operations and forwards results", async () => {
    const scope = createSessionScope();
    await expect(scope.run(undefined, async () => 7)).resolves.toBe(7);
  });

  it("aborts the owned signal when the caller signal aborts", async () => {
    const scope = createSessionScope();
    const caller = new AbortController();
    const pending = scope.run(caller.signal, (signal) => {
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    caller.abort();
    await expect(pending).rejects.toThrow(/aborted/);
  });

  it("rejects a resolved operation when the owned signal aborted meanwhile", async () => {
    const scope = createSessionScope();
    const caller = new AbortController();
    const pending = scope.run(caller.signal, async () => {
      caller.abort();
      return "stale result";
    });
    await expect(pending).rejects.toThrow(/aborted/);
  });

  it("rejects an already-aborted caller signal", async () => {
    const scope = createSessionScope();
    const caller = new AbortController();
    caller.abort();
    await expect(scope.run(caller.signal, async () => "never")).rejects.toThrow(/aborted/);
  });

  it("close aborts in-flight operations and awaits their settle", async () => {
    const scope = createSessionScope();
    const settled = deferred<string>();
    const pending = scope.run(undefined, async (signal) => {
      await new Promise<void>((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
      });
      return "unreachable";
    });
    const pendingB = scope.run(undefined, async () => {
      await settled.promise;
      return "b";
    });

    const closing = scope.close();
    await expect(pending).rejects.toThrow(/stopped|closing/);
    settled.resolve("done");
    // A result completed after the abort is discarded.
    await expect(pendingB).rejects.toThrow(/closing/);
    const outcomes = await closing;
    expect(outcomes).toHaveLength(2);
  });

  it("rejects operations started after close", async () => {
    const scope = createSessionScope();
    await scope.close();
    await expect(scope.run(undefined, async () => "never")).rejects.toThrow(/session is closing/);
  });

  it("is idempotent across repeated close calls", async () => {
    const scope = createSessionScope();
    const first = scope.close();
    expect(scope.close()).toBe(first);
  });
});
