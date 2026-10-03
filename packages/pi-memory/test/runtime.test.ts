import { describe, expect, it, vi } from "vitest";

import { Runtime } from "../src/runtime.ts";

describe("Runtime V3 behavior", () => {
  it("is disabled by default and controlled by the userEnabled toggle", () => {
    const runtime = new Runtime();

    expect(runtime.isActive()).toBe(false);

    runtime.userEnabled = true;
    expect(runtime.isActive()).toBe(true);

    runtime.userEnabled = false;
    expect(runtime.isActive()).toBe(false);

    // Session start resets the toggle back to the default (disabled)
    runtime.userEnabled = undefined;
    expect(runtime.isActive()).toBe(false);
  });

  it("tracks consolidation task state", async () => {
    const runtime = new Runtime();
    let release: (() => void) | undefined;
    const work = new Promise<void>((resolve) => {
      release = resolve;
    });

    const promise = runtime.launchConsolidationTask({ hasUI: false }, async () => {
      runtime.consolidationPhase = "observer";
      await work;
    });

    expect(runtime.consolidationInFlight).toBe(true);
    expect(runtime.consolidationPromise).toBe(promise);
    expect(runtime.consolidationPhase).toBe("observer");
    release?.();
    await promise;
    expect(runtime.consolidationInFlight).toBe(false);
    expect(runtime.consolidationPromise).toBeNull();
    expect(runtime.consolidationPhase).toBeUndefined();
  });

  it("records stage-specific consolidation errors", () => {
    const runtime = new Runtime();
    const notify = vi.fn();

    expect(
      runtime.recordConsolidationStageError(
        { hasUI: true, ui: { notify } },
        "observer",
        new Error("observe failed"),
      ),
    ).toBe("observe failed");
    expect(
      runtime.recordConsolidationStageError(
        { hasUI: true, ui: { notify } },
        "reflector",
        new Error("reflect failed"),
      ),
    ).toBe("reflect failed");
    expect(
      runtime.recordConsolidationStageError(
        { hasUI: true, ui: { notify } },
        "dropper",
        "drop failed",
      ),
    ).toBe("drop failed");

    expect(runtime.lastObserverError).toBe("observe failed");
    expect(runtime.lastReflectorError).toBe("reflect failed");
    expect(runtime.lastDropperError).toBe("drop failed");
    expect(notify).toHaveBeenCalledWith("Memory: observer failed: observe failed", "warning");
    expect(notify).toHaveBeenCalledWith("Memory: reflector failed: reflect failed", "warning");
    expect(notify).toHaveBeenCalledWith("Memory: dropper failed: drop failed", "warning");
  });

  it("keeps compaction flags independent", () => {
    const runtime = new Runtime();
    runtime.compactInFlight = true;
    runtime.compactHookInFlight = true;
    expect(runtime.consolidationInFlight).toBe(false);
    expect(runtime.consolidationPhase).toBeUndefined();
  });
});
