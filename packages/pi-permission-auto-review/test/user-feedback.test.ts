import assert from "node:assert";
import { describe, it } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { notifyReviewNotice } from "../review.ts";

type FakeUI = {
  notifyCalls: Array<{ message: string; level: string }>;
  notify?: (message: string, level: string) => void;
};

function fakeCtx(ui?: FakeUI): ExtensionContext {
  return { hasUI: !!ui, ui } as unknown as ExtensionContext;
}

describe("notifyReviewNotice", () => {
  it("does nothing when there is no UI", () => {
    assert.doesNotThrow(() =>
      notifyReviewNotice(undefined, {
        outcome: "allow",
        surface: "bash",
      }),
    );
  });

  it("notifies with joined parts", () => {
    const ui: FakeUI = { notifyCalls: [] };
    ui.notify = (message, level) => ui.notifyCalls.push({ message, level });
    notifyReviewNotice(fakeCtx(ui), {
      outcome: "allow",
      surface: "bash",
      target: "ls -la",
      reason: "safe command",
    });
    assert.strictEqual(ui.notifyCalls.length, 1);
    assert.ok(ui.notifyCalls[0].message.includes("ls -la"));
    assert.ok(ui.notifyCalls[0].message.includes("allow"));
    assert.ok(ui.notifyCalls[0].message.includes("safe command"));
    assert.strictEqual(ui.notifyCalls[0].level, "info");
  });

  it("uses warning level for deny", () => {
    const ui: FakeUI = { notifyCalls: [] };
    ui.notify = (message, level) => ui.notifyCalls.push({ message, level });
    notifyReviewNotice(fakeCtx(ui), {
      outcome: "deny",
      surface: "bash",
    });
    assert.strictEqual(ui.notifyCalls[0].level, "warning");
  });

  it("omits undefined parts", () => {
    const ui: FakeUI = { notifyCalls: [] };
    ui.notify = (message, level) => ui.notifyCalls.push({ message, level });
    notifyReviewNotice(fakeCtx(ui), {
      outcome: "defer",
      surface: "bash",
    });
    assert.ok(ui.notifyCalls[0].message.includes("defer"));
    assert.ok(!ui.notifyCalls[0].message.includes("undefined"));
  });

  it("swallows ui.notify throws", () => {
    const ui: FakeUI = {
      notifyCalls: [],
      notify: () => {
        throw new Error("ui broken");
      },
    };
    assert.doesNotThrow(() =>
      notifyReviewNotice(fakeCtx(ui), { outcome: "allow", surface: "bash" }),
    );
  });
});
