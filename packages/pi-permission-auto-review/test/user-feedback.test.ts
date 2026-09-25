import { describe, expect, it } from "vitest";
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
    expect(() =>
      notifyReviewNotice(undefined, {
        outcome: "allow",
        surface: "bash",
      }),
    ).not.toThrow();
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
    expect(ui.notifyCalls).toHaveLength(1);
    expect(ui.notifyCalls[0].message).toContain("ls -la");
    expect(ui.notifyCalls[0].message).toContain("allow");
    expect(ui.notifyCalls[0].message).toContain("safe command");
    expect(ui.notifyCalls[0].level).toBe("info");
  });

  it("uses the warning level for deny", () => {
    const ui: FakeUI = { notifyCalls: [] };
    ui.notify = (message, level) => ui.notifyCalls.push({ message, level });
    notifyReviewNotice(fakeCtx(ui), {
      outcome: "deny",
      surface: "bash",
    });
    expect(ui.notifyCalls[0].level).toBe("warning");
  });

  it("omits undefined parts", () => {
    const ui: FakeUI = { notifyCalls: [] };
    ui.notify = (message, level) => ui.notifyCalls.push({ message, level });
    notifyReviewNotice(fakeCtx(ui), {
      outcome: "defer",
      surface: "bash",
    });
    expect(ui.notifyCalls[0].message).toContain("defer");
    expect(ui.notifyCalls[0].message).not.toContain("undefined");
  });

  it("swallows ui.notify throws", () => {
    const ui: FakeUI = {
      notifyCalls: [],
      notify: () => {
        throw new Error("ui broken");
      },
    };
    expect(() =>
      notifyReviewNotice(fakeCtx(ui), { outcome: "allow", surface: "bash" }),
    ).not.toThrow();
  });
});
