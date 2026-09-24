import assert from "node:assert/strict";
import { test } from "node:test";
import {
  caffeinateArgs,
  currentMode,
  formatMode,
  getInhibitorCommand,
  windowsInhibitorScript,
} from "../inhibitors.ts";

test("mode defaults to display and follows PI_CAFFEINATE_MODE", () => {
  delete process.env.PI_CAFFEINATE_MODE;
  assert.equal(currentMode(), "display");
  process.env.PI_CAFFEINATE_MODE = "sleep";
  assert.equal(currentMode(), "sleep");
  process.env.PI_CAFFEINATE_MODE = "display";
  assert.equal(currentMode(), "display");
  delete process.env.PI_CAFFEINATE_MODE;
});

test("caffeinate flags per mode", () => {
  assert.deepEqual(caffeinateArgs("display"), ["-dimsu"]);
  assert.deepEqual(caffeinateArgs("sleep"), ["-ims"]);
});

test("windows inhibitor script sets and releases execution state", () => {
  assert.ok(windowsInhibitorScript("sleep").includes("0x80000001"));
  assert.ok(windowsInhibitorScript("display").includes("0x80000003"));
  assert.ok(windowsInhibitorScript("display").includes("0x80000000"));
});

test("formatMode labels", () => {
  assert.equal(formatMode("display"), "display-awake");
  assert.equal(formatMode("sleep"), "system-awake");
});

if (process.platform === "darwin") {
  test("macOS runs caffeinate under a parent-bound watcher", () => {
    const command = getInhibitorCommand("display");
    assert.ok(command);
    assert.equal(command.command, "sh");
    assert.equal(command.args[3], String(process.pid));
    assert.ok(command.args.includes("caffeinate"));
    assert.ok(command.args.includes("-dimsu"));
  });
}
