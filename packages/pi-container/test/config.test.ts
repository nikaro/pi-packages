import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadContainerConfig } from "../src/config.ts";

const TMP_DIR = join(process.cwd(), ".tmp-test-container-config");

afterAll(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});
const GLOBAL_CONFIG = join(TMP_DIR, "container.json");
const PROJECT_DIR = join(TMP_DIR, "project");
const PROJECT_CONFIG = join(PROJECT_DIR, ".pi", "container.json");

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

describe("loadContainerConfig", () => {
  it("returns an empty config when no files exist", () => {
    setup();
    expect(loadContainerConfig(PROJECT_DIR, false, TMP_DIR)).toEqual({});
  });

  it("reads the global container.json from the agent dir", () => {
    setup({ smolfile: "Smolfile", image: "img:1", mounts: ["/a:/a"], nodeModules: false });
    expect(loadContainerConfig(PROJECT_DIR, false, TMP_DIR)).toEqual({
      smolfile: "Smolfile",
      image: "img:1",
      mounts: ["/a:/a"],
      nodeModules: false,
    });
  });

  it("ignores the project config when the project is not trusted", () => {
    setup({ image: "global:1" }, { image: "project:2" });
    expect(loadContainerConfig(PROJECT_DIR, false, TMP_DIR)).toEqual({ image: "global:1" });
  });

  it("lets the trusted project config override the global one key by key", () => {
    setup(
      { smolfile: "global.toml", image: "global:1", mounts: ["/a:/a"] },
      { image: "project:2" },
    );
    expect(loadContainerConfig(PROJECT_DIR, true, TMP_DIR)).toEqual({
      smolfile: "global.toml",
      image: "project:2",
      mounts: ["/a:/a"],
    });
  });

  it("drops invalid values and warns", () => {
    setup({ smolfile: 42, image: "  ", mounts: "/a:/a", nodeModules: false });
    const { result, warns } = captureWarns(() => loadContainerConfig(PROJECT_DIR, false, TMP_DIR));
    expect(result).toEqual({ nodeModules: false });
    expect(warns.some((w) => w.includes('"smolfile"'))).toBe(true);
    expect(warns.some((w) => w.includes('"image"'))).toBe(true);
    expect(warns.some((w) => w.includes('"mounts"'))).toBe(true);
  });

  it("warns that the runtime key is obsolete", () => {
    setup({ runtime: "docker", image: "img:1" });
    const { result, warns } = captureWarns(() => loadContainerConfig(PROJECT_DIR, false, TMP_DIR));
    expect(result).toEqual({ image: "img:1" });
    expect(warns.some((w) => w.includes('"runtime"'))).toBe(true);
    expect(warns.some((w) => w.includes("smolvm"))).toBe(true);
  });

  it("ignores a file that is not valid JSON or not an object", () => {
    setup();
    writeFileSync(GLOBAL_CONFIG, "{ not json");
    const { result, warns } = captureWarns(() => loadContainerConfig(PROJECT_DIR, false, TMP_DIR));
    expect(result).toEqual({});
    expect(warns.some((w) => w.includes("invalid JSON"))).toBe(true);

    writeFileSync(GLOBAL_CONFIG, JSON.stringify([1, 2]));
    const second = captureWarns(() => loadContainerConfig(PROJECT_DIR, false, TMP_DIR));
    expect(second.result).toEqual({});
    expect(second.warns.some((w) => w.includes("must be an object"))).toBe(true);
  });

  it("drops blank and non-string mount entries", () => {
    setup({ mounts: ["/a:/a", "", "  ", 42] });
    expect(loadContainerConfig(PROJECT_DIR, false, TMP_DIR).mounts).toEqual(["/a:/a"]);
  });

  it("reads env from both files and lets the project override the global one", () => {
    setup({ env: ["FOO", "BAR"] }, { env: ["BAZ"] });
    expect(loadContainerConfig(PROJECT_DIR, false, TMP_DIR).env).toEqual(["FOO", "BAR"]);
    expect(loadContainerConfig(PROJECT_DIR, true, TMP_DIR).env).toEqual(["BAZ"]);
  });

  it("drops blank and non-string env entries", () => {
    setup({ env: ["FOO", "", "  ", 42] });
    expect(loadContainerConfig(PROJECT_DIR, false, TMP_DIR).env).toEqual(["FOO"]);
  });

  it("warns when env is not an array", () => {
    setup({ env: "FOO" });
    const { result, warns } = captureWarns(() => loadContainerConfig(PROJECT_DIR, false, TMP_DIR));
    expect(result).toEqual({});
    expect(warns.some((w) => w.includes('"env"'))).toBe(true);
  });
});
