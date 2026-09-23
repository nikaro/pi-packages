import assert from "node:assert";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../config.ts";

const TMP_DIR = join(process.cwd(), ".tmp-test-config");

describe("loadConfig", () => {
  it("returns empty config when no files exist", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    const config = loadConfig(TMP_DIR, false, TMP_DIR);
    assert.deepStrictEqual(config.authorizerChain, []);
    assert.strictEqual(config.surfaces.size, 0);
  });

  it("merges global and project with last-match-wins", () => {
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      join(TMP_DIR, "permissions.json"),
      JSON.stringify({
        permission: {
          bash: {
            "*": "ask",
            ls: "allow",
          },
        },
      }),
    );

    const projectPath = join(TMP_DIR, ".pi");
    mkdirSync(projectPath, { recursive: true });
    writeFileSync(
      join(projectPath, "permissions.json"),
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
      join(TMP_DIR, "permissions.json"),
      JSON.stringify({
        permission: {
          bash: { "*": "ask" },
        },
      }),
    );
    const projectPath = join(TMP_DIR, ".pi");
    mkdirSync(projectPath, { recursive: true });
    writeFileSync(
      join(projectPath, "permissions.json"),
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
