import assert from "node:assert";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../config.ts";

const TMP_DIR = join(process.cwd(), ".tmp-test-config");
const GLOBAL_CONFIG = join(TMP_DIR, "permissions.json");
const PROJECT_DIR = join(TMP_DIR, ".pi");
const PROJECT_CONFIG = join(PROJECT_DIR, "permissions.json");

/** Capture warnConfig output (console.error) while running fn. */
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

describe("loadConfig", () => {
  it("returns empty config when no files exist", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    const { result: config, warns } = captureWarns(() =>
      loadConfig(TMP_DIR, false, TMP_DIR),
    );
    assert.deepStrictEqual(config.authorizerChain, []);
    assert.strictEqual(config.surfaces.size, 0);
    assert.strictEqual(warns.length, 0);
  });

  it("merges global and project with last-match-wins", () => {
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({
        permission: {
          bash: {
            "*": "ask",
            ls: "allow",
          },
        },
      }),
    );

    mkdirSync(PROJECT_DIR, { recursive: true });
    writeFileSync(
      PROJECT_CONFIG,
      JSON.stringify({
        permission: {
          bash: {
            ls: "deny",
          },
        },
      }),
    );

    const config = loadConfig(TMP_DIR, true, TMP_DIR);
    const bashRules = config.surfaces.get("bash")!.rules;
    assert.strictEqual(bashRules.length, 3);
    assert.strictEqual(bashRules[0].pattern.raw, "*");
    assert.strictEqual(bashRules[1].pattern.raw, "ls");
    assert.strictEqual(bashRules[2].pattern.raw, "ls");
    assert.strictEqual(bashRules[2].state, "deny");

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("skips project config when untrusted", () => {
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({
        permission: {
          bash: { "*": "ask" },
        },
      }),
    );
    mkdirSync(PROJECT_DIR, { recursive: true });
    writeFileSync(
      PROJECT_CONFIG,
      JSON.stringify({
        permission: {
          bash: { rm: "deny" },
        },
      }),
    );

    const config = loadConfig(TMP_DIR, false, TMP_DIR);
    const bashRules = config.surfaces.get("bash")!.rules;
    assert.strictEqual(bashRules.length, 1);
    assert.strictEqual(bashRules[0].pattern.raw, "*");

    rmSync(TMP_DIR, { recursive: true, force: true });
  });
});

describe("loadConfig fail-safe", () => {
  it("degrades to ask-everything when the global config is unparseable", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(GLOBAL_CONFIG, "{not json");
    // A valid project config must not be trusted while the global file is broken
    mkdirSync(PROJECT_DIR, { recursive: true });
    writeFileSync(
      PROJECT_CONFIG,
      JSON.stringify({ permission: { bash: { "*": "allow" } } }),
    );

    const { result: config, warns } = captureWarns(() =>
      loadConfig(TMP_DIR, true, TMP_DIR),
    );

    assert.ok(warns.some((w) => w.includes(GLOBAL_CONFIG)));
    // Ask-all floor covers the catch-all surface and the path tools (which
    // never consult the catch-all in index.ts); bash falls to the catch-all.
    assert.strictEqual(config.surfaces.get("bash"), undefined);
    for (const surface of [
      "*",
      "path",
      "external_directory",
      "external_directory_read",
    ]) {
      const rules = config.surfaces.get(surface)!.rules;
      assert.strictEqual(rules.length, 1, surface);
      assert.strictEqual(rules[0].pattern.raw, "*", surface);
      assert.strictEqual(rules[0].state, "ask", surface);
    }
    assert.deepStrictEqual(config.authorizerChain, []);
    // Project rules were not merged on top of the floor
    assert.strictEqual(config.surfaces.get("*")!.rules.length, 1);

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("treats a non-object permission key as broken", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(GLOBAL_CONFIG, JSON.stringify({ permission: "allow" }));

    const { result: config, warns } = captureWarns(() =>
      loadConfig(TMP_DIR, false, TMP_DIR),
    );

    assert.ok(warns.length > 0);
    assert.strictEqual(config.surfaces.get("path")!.rules[0].state, "ask");

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("treats invalid state values as ask and keeps the rest working", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({
        permission: {
          bash: { "*": "ask", ls: "alow", "rm *": { action: "denyy" } },
        },
      }),
    );

    const { result: config, warns } = captureWarns(() =>
      loadConfig(TMP_DIR, false, TMP_DIR),
    );

    const rules = config.surfaces.get("bash")!.rules;
    assert.strictEqual(rules.length, 3);
    const ls = rules.find((r) => r.pattern.raw === "ls");
    assert.strictEqual(ls?.state, "ask");
    const rm = rules.find((r) => r.pattern.raw === "rm *");
    assert.strictEqual(rm?.state, "ask");
    const star = rules.find((r) => r.pattern.raw === "*");
    assert.strictEqual(star?.state, "ask");
    assert.ok(warns.length >= 2);
    assert.ok(warns.every((w) => w.includes(GLOBAL_CONFIG)));

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("treats invalid rule values as ask", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({ permission: { bash: { ls: 42 } } }),
    );

    const { result: config } = captureWarns(() =>
      loadConfig(TMP_DIR, false, TMP_DIR),
    );

    const rules = config.surfaces.get("bash")!.rules;
    assert.strictEqual(rules.length, 1);
    assert.strictEqual(rules[0].state, "ask");

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("treats a string surface as ask-all, other surfaces untouched", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({ permission: { bash: "allow", path: { "*": "ask" } } }),
    );

    const { result: config } = captureWarns(() =>
      loadConfig(TMP_DIR, false, TMP_DIR),
    );

    const bash = config.surfaces.get("bash")!.rules;
    assert.strictEqual(bash.length, 1);
    assert.strictEqual(bash[0].pattern.raw, "*");
    assert.strictEqual(bash[0].state, "ask");
    const path = config.surfaces.get("path")!.rules;
    assert.strictEqual(path.length, 1);
    assert.strictEqual(path[0].state, "ask");

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("ignores a broken project config but keeps global rules", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({ permission: { bash: { "*": "ask", ls: "allow" } } }),
    );
    mkdirSync(PROJECT_DIR, { recursive: true });
    writeFileSync(PROJECT_CONFIG, "{broken");

    const { result: config, warns } = captureWarns(() =>
      loadConfig(TMP_DIR, true, TMP_DIR),
    );

    assert.ok(warns.some((w) => w.includes(PROJECT_CONFIG)));
    const bash = config.surfaces.get("bash")!.rules;
    assert.strictEqual(bash.length, 2);
    assert.strictEqual(bash[0].pattern.raw, "*");
    assert.strictEqual(bash[0].state, "ask");

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("drops non-string authorizerChain entries", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({
        authorizerChain: ["auto-review", 42, null],
        permission: {},
      }),
    );

    const { result: config } = captureWarns(() =>
      loadConfig(TMP_DIR, false, TMP_DIR),
    );

    assert.deepStrictEqual(config.authorizerChain, ["auto-review"]);

    rmSync(TMP_DIR, { recursive: true, force: true });
  });
});
