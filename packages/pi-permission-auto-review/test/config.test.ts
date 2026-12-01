import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadAutoReviewConfig, resolveModelRefs, resolveTimeoutMs } from "../config.ts";

const TMP_DIR = join(process.cwd(), ".tmp-test-auto-review-config");

afterAll(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});
const GLOBAL_CONFIG = join(TMP_DIR, "auto-review.json");
const PROJECT_DIR = join(TMP_DIR, "project");
const PROJECT_CONFIG = join(PROJECT_DIR, ".pi", "auto-review.json");

/** Capture console.error warnings while running fn. */
function captureWarns<T>(fn: () => T): { result: T; warns: string[] } {
  const warns: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    warns.push(args.join(" "));
  };
  try {
    return { result: fn(), warns };
  } finally {
    console.error = original;
  }
}

function setup(global?: unknown, project?: unknown): void {
  rmSync(TMP_DIR, { recursive: true, force: true });
  mkdirSync(PROJECT_DIR, { recursive: true });
  if (global !== undefined) writeFileSync(GLOBAL_CONFIG, JSON.stringify(global));
  if (project !== undefined) {
    mkdirSync(join(PROJECT_DIR, ".pi"), { recursive: true });
    writeFileSync(PROJECT_CONFIG, JSON.stringify(project));
  }
}

describe("loadAutoReviewConfig", () => {
  it("returns an empty config when no files exist", () => {
    setup();
    expect(loadAutoReviewConfig(PROJECT_DIR, false, TMP_DIR)).toEqual({});
  });

  it("reads the global auto-review.json from the agent dir", () => {
    setup({ models: ["anthropic/claude-haiku-4-5"] });
    expect(loadAutoReviewConfig(PROJECT_DIR, false, TMP_DIR)).toEqual({
      models: ["anthropic/claude-haiku-4-5"],
    });
  });

  it("ignores the project config when the project is not trusted", () => {
    setup({ models: ["a/1"] }, { models: ["b/2"] });
    expect(loadAutoReviewConfig(PROJECT_DIR, false, TMP_DIR)).toEqual({ models: ["a/1"] });
  });

  it("lets the trusted project config override the global one key by key", () => {
    setup({ models: ["a/1"] }, { models: ["b/2"] });
    expect(loadAutoReviewConfig(PROJECT_DIR, true, TMP_DIR)).toEqual({ models: ["b/2"] });
  });

  it("drops non-string model entries and warns", () => {
    setup({ models: ["a/1", 42, ""] });
    const { result } = captureWarns(() => loadAutoReviewConfig(PROJECT_DIR, false, TMP_DIR));
    expect(result).toEqual({ models: ["a/1"] });
  });

  it("reads an integer timeout in seconds", () => {
    setup({ timeout: 30 });
    expect(loadAutoReviewConfig(PROJECT_DIR, false, TMP_DIR)).toEqual({ timeout: 30 });
  });

  it("drops a bad timeout and warns", () => {
    for (const bad of ["fast", 1.5, -1]) {
      setup({ timeout: bad });
      const { result, warns } = captureWarns(() =>
        loadAutoReviewConfig(PROJECT_DIR, false, TMP_DIR),
      );
      expect(result).toEqual({});
      expect(warns.some((w) => w.includes('"timeout"'))).toBe(true);
    }
  });

  it("warns when models is not an array", () => {
    setup({ models: "a/1" });
    const { result, warns } = captureWarns(() => loadAutoReviewConfig(PROJECT_DIR, false, TMP_DIR));
    expect(result).toEqual({});
    expect(warns.some((w) => w.includes('"models"'))).toBe(true);
  });

  it("ignores a file that is not valid JSON or not an object", () => {
    setup();
    writeFileSync(GLOBAL_CONFIG, "{ not json");
    const { result, warns } = captureWarns(() => loadAutoReviewConfig(PROJECT_DIR, false, TMP_DIR));
    expect(result).toEqual({});
    expect(warns.some((w) => w.includes("invalid JSON"))).toBe(true);
    writeFileSync(GLOBAL_CONFIG, "[1, 2]");
    const { result: result2, warns: warns2 } = captureWarns(() =>
      loadAutoReviewConfig(PROJECT_DIR, false, TMP_DIR),
    );
    expect(result2).toEqual({});
    expect(warns2.some((w) => w.includes("must be an object"))).toBe(true);
  });
});

describe("resolveModelRefs", () => {
  it("reads the models array from the config", () => {
    expect(resolveModelRefs({}, { models: ["a/1", " b/2 "] })).toEqual(["a/1", "b/2"]);
  });

  it("lets the env var win over the config file", () => {
    expect(resolveModelRefs({ PI_AUTO_REVIEW_MODELS: "x/9" }, { models: ["a/1"] })).toEqual([
      "x/9",
    ]);
  });

  it("splits the env var on commas and drops blanks", () => {
    expect(resolveModelRefs({ PI_AUTO_REVIEW_MODELS: " a/1 , ,b/2" }, {})).toEqual(["a/1", "b/2"]);
  });

  it("returns nothing when neither env nor config set models", () => {
    expect(resolveModelRefs({}, {})).toEqual([]);
  });
});

describe("resolveTimeoutMs", () => {
  it("converts the config timeout from seconds to milliseconds", () => {
    expect(resolveTimeoutMs({}, { timeout: 30 })).toBe(30000);
    expect(resolveTimeoutMs({}, { timeout: 0 })).toBe(0);
  });

  it("returns undefined when neither env nor config set a timeout", () => {
    expect(resolveTimeoutMs({}, {})).toBeUndefined();
  });

  it("lets PI_AUTO_REVIEW_TIMEOUT (seconds) win over the config", () => {
    expect(resolveTimeoutMs({ PI_AUTO_REVIEW_TIMEOUT: "5" }, { timeout: 30 })).toBe(5000);
    expect(resolveTimeoutMs({ PI_AUTO_REVIEW_TIMEOUT: "0" }, { timeout: 30 })).toBe(0);
  });

  it("falls through an invalid env value to the config", () => {
    expect(resolveTimeoutMs({ PI_AUTO_REVIEW_TIMEOUT: "  " }, { timeout: 30 })).toBe(30000);
    expect(resolveTimeoutMs({ PI_AUTO_REVIEW_TIMEOUT: "soon" }, { timeout: 30 })).toBe(30000);
    expect(resolveTimeoutMs({ PI_AUTO_REVIEW_TIMEOUT: "-5" }, { timeout: 30 })).toBe(30000);
  });
});
