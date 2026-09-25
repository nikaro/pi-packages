import { describe, expect, it } from "vitest";
import {
  caffeinateArgs,
  currentMode,
  formatMode,
  getInhibitorCommand,
  windowsInhibitorScript,
} from "../inhibitors.ts";

describe("mode", () => {
  it("defaults to display and follows PI_CAFFEINATE_MODE", () => {
    delete process.env.PI_CAFFEINATE_MODE;
    expect(currentMode()).toBe("display");
    process.env.PI_CAFFEINATE_MODE = "sleep";
    expect(currentMode()).toBe("sleep");
    process.env.PI_CAFFEINATE_MODE = "display";
    expect(currentMode()).toBe("display");
    delete process.env.PI_CAFFEINATE_MODE;
  });
});

describe("caffeinate flags", () => {
  it("uses correct flags per mode", () => {
    expect(caffeinateArgs("display")).toEqual(["-dimsu"]);
    expect(caffeinateArgs("sleep")).toEqual(["-ims"]);
  });
});

describe("windows inhibitor script", () => {
  it("sets and releases execution state", () => {
    expect(windowsInhibitorScript("sleep")).toContain("0x80000001");
    expect(windowsInhibitorScript("display")).toContain("0x80000003");
    expect(windowsInhibitorScript("display")).toContain("0x80000000");
  });
});

describe("formatMode", () => {
  it("labels modes correctly", () => {
    expect(formatMode("display")).toBe("display-awake");
    expect(formatMode("sleep")).toBe("system-awake");
  });
});

describe.runIf(process.platform === "darwin")("macOS inhibitor", () => {
  it("runs caffeinate under a parent-bound watcher", () => {
    const command = getInhibitorCommand("display");
    expect(command).toBeTruthy();
    expect(command!.command).toBe("sh");
    expect(command!.args[3]).toBe(String(process.pid));
    expect(command!.args.some((a) => a === "caffeinate" || a.endsWith("/caffeinate"))).toBe(true);
    expect(command!.args).toContain("-dimsu");
  });
});
