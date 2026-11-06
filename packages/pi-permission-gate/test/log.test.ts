import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger } from "../log.ts";

const logDir = join(process.env.PI_CODING_AGENT_DIR!, "logs");
const logFile = join(logDir, "permission.log");

function lastLine(file: string): string {
  return readFileSync(file, "utf8").trimEnd().split("\n").at(-1)!;
}

afterEach(() => {
  rmSync(logDir, { recursive: true, force: true });
  delete process.env.PI_PERMISSION_DEBUG;
});

describe("Logger.info", () => {
  it("appends a timestamped [info] line without debug enabled", () => {
    createLogger("permission-gate").info("deny", "path", "/tmp/x", 'rule "*.env*":', "No dotenv");
    expect(lastLine(logFile)).toMatch(
      /^\[\d{4}-\d{2}-\d{2}T[0-9:.]+Z\] \[permission-gate\] \[info\] deny path \/tmp\/x rule "\*\.env\*": No dotenv$/,
    );
  });

  it("stringifies non-string args", () => {
    createLogger("permission-gate").info("ask", "bash", { command: "ls" });
    expect(lastLine(logFile)).toContain('{"command":"ls"}');
  });
});

describe("Logger.debug", () => {
  it("writes [debug] lines only when PI_PERMISSION_DEBUG is set", () => {
    const log = createLogger("permission-gate");
    log.debug("quiet");
    expect(existsSync(logFile)).toBe(false);

    process.env.PI_PERMISSION_DEBUG = "1";
    log.debug("loud");
    expect(lastLine(logFile)).toContain("[debug] loud");
  });
});

describe("log rotation", () => {
  it("renames a file past 1 MiB to permission.log.1 and appends to a fresh file", () => {
    mkdirSync(logDir, { recursive: true });
    writeFileSync(logFile, `${"x".repeat(1024 * 1024 + 1)}\n`);
    createLogger("permission-gate").info("after rotation");
    expect(existsSync(`${logFile}.1`)).toBe(true);
    expect(readFileSync(`${logFile}.1`, "utf8").startsWith("xxx")).toBe(true);
    expect(lastLine(logFile)).toContain("after rotation");
  });

  it("appends without rotating while the file is small", () => {
    createLogger("permission-gate").info("first");
    createLogger("permission-gate").info("second");
    expect(existsSync(`${logFile}.1`)).toBe(false);
    const lines = readFileSync(logFile, "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(2);
  });
});

describe("createLogger", () => {
  it("tags lines with the given source", () => {
    process.env.PI_PERMISSION_DEBUG = "1";
    const log = createLogger("auto-review");
    log.debug("tracing");
    log.info("verdict");
    const lines = readFileSync(logFile, "utf8").trimEnd().split("\n");
    expect(lines.at(-2)).toMatch(/\[auto-review\] \[debug\] tracing$/);
    expect(lines.at(-1)).toMatch(/\[auto-review\] \[info\] verdict$/);
  });
});
