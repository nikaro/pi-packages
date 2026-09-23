import assert from "node:assert";
import { describe, it } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { notifyReviewNotice, setReviewStatus } from "../review.ts";

type FakeUI = {
  setStatusCalls: Array<{ key: string; text?: string }>;
  notifyCalls: Array<{ message: string; level: string }>;
  setStatus?: (key: string, text?: string) => void;
  notify?: (message: string, level: string) => void;
};

function fakeCtx(ui?: FakeUI): ExtensionContext {
  return { hasUI: !!ui, ui } as unknown as ExtensionContext;
}

describe("setReviewStatus", () => {
  it("does nothing when there is no UI", () => {
    assert.doesNotThrow(() => setReviewStatus(undefined, "working"));
    assert.doesNotThrow(() => setReviewStatus(fakeCtx(undefined), "working"));
  });

  it("calls ui.setStatus when UI is present", () => {
    const ui: FakeUI = { setStatusCalls: [], notifyCalls: [] };
    ui.setStatus = (key, text) => ui.setStatusCalls.push({ key, text });
    setReviewStatus(fakeCtx(ui), "reviewing");
    assert.strictEqual(ui.setStatusCalls.length, 1);
    assert.strictEqual(ui.setStatusCalls[0].key, "pi-permission-auto-review");
    assert.strictEqual(ui.setStatusCalls[0].text, "reviewing");
  });

  it("clears status when text is undefined", () => {
    const ui: FakeUI = { setStatusCalls: [], notifyCalls: [] };
    ui.setStatus = (key, text) => ui.setStatusCalls.push({ key, text });
    setReviewStatus(fakeCtx(ui), undefined);
    assert.strictEqual(ui.setStatusCalls.length, 1);
    assert.strictEqual(ui.setStatusCalls[0].text, undefined);
  });

  it("swallows ui.setStatus throws", () => {
    const ui: FakeUI = {
      setStatusCalls: [],
      notifyCalls: [],
      setStatus: () => {
        throw new Error("ui broken");
      },
    };
    assert.doesNotThrow(() => setReviewStatus(fakeCtx(ui), "working"));
  });
});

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
    const ui: FakeUI = { setStatusCalls: [], notifyCalls: [] };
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
    const ui: FakeUI = { setStatusCalls: [], notifyCalls: [] };
    ui.notify = (message, level) => ui.notifyCalls.push({ message, level });
    notifyReviewNotice(fakeCtx(ui), {
      outcome: "deny",
      surface: "bash",
    });
    assert.strictEqual(ui.notifyCalls[0].level, "warning");
  });

  it("omits undefined parts", () => {
    const ui: FakeUI = { setStatusCalls: [], notifyCalls: [] };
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
      setStatusCalls: [],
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
