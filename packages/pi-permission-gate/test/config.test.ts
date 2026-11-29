import { describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
  it("returns an empty config when no files exist", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    const { result: config, warns } = captureWarns(() => loadConfig(TMP_DIR, false, TMP_DIR));
    expect(config.authorizerChain).toEqual([]);
    expect(config.surfaces.size).toBe(0);
    expect(config.timeoutMs).toBe(300_000);
    expect(warns).toHaveLength(0);
  });

  it("loads timeoutMs from global config", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({
        timeoutMs: 60_000,
        permission: {},
      }),
    );

    const config = loadConfig(TMP_DIR, false, TMP_DIR);
    expect(config.timeoutMs).toBe(60_000);

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("lets project timeoutMs override global timeoutMs", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({
        timeoutMs: 60_000,
        permission: {},
      }),
    );
    mkdirSync(PROJECT_DIR, { recursive: true });
    writeFileSync(
      PROJECT_CONFIG,
      JSON.stringify({
        timeoutMs: 30_000,
        permission: {},
      }),
    );

    const config = loadConfig(TMP_DIR, true, TMP_DIR);
    expect(config.timeoutMs).toBe(30_000);

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("warns and uses default when timeoutMs is invalid", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({
        timeoutMs: -100,
        permission: {},
      }),
    );

    const { result: config, warns } = captureWarns(() => loadConfig(TMP_DIR, false, TMP_DIR));
    expect(config.timeoutMs).toBe(300_000);
    expect(warns.some((w) => w.includes("timeoutMs") && w.includes("default"))).toBe(true);

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("treats timeoutMs: 0 as disabled (infinite wait)", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({
        timeoutMs: 0,
        permission: {},
      }),
    );

    const config = loadConfig(TMP_DIR, false, TMP_DIR);
    expect(config.timeoutMs).toBe(0);

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("merges global and project config with last-match-wins", () => {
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
    expect(bashRules).toHaveLength(3);
    expect(bashRules[0].pattern.raw).toBe("*");
    expect(bashRules[1].pattern.raw).toBe("ls");
    expect(bashRules[2].pattern.raw).toBe("ls");
    expect(bashRules[2].state).toBe("deny");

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
    expect(bashRules).toHaveLength(1);
    expect(bashRules[0].pattern.raw).toBe("*");

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("treats a bare string surface as a catch-all rule", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({ permission: { bash: "allow", path: { "*": "ask" } } }),
    );

    const { result: config, warns } = captureWarns(() => loadConfig(TMP_DIR, false, TMP_DIR));

    const bash = config.surfaces.get("bash")!.rules;
    expect(bash).toHaveLength(1);
    expect(bash[0].pattern.raw).toBe("*");
    expect(bash[0].state).toBe("allow");
    const path = config.surfaces.get("path")!.rules;
    expect(path).toHaveLength(1);
    expect(path[0].state).toBe("ask");
    expect(warns).toHaveLength(0);

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("treats an action-object surface as a catch-all rule with reason", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({
        permission: { other_tool: { action: "deny", reason: "No external tool" } },
      }),
    );

    const { result: config, warns } = captureWarns(() => loadConfig(TMP_DIR, false, TMP_DIR));

    const ext = config.surfaces.get("other_tool")!.rules;
    expect(ext).toHaveLength(1);
    expect(ext[0].pattern.raw).toBe("*");
    expect(ext[0].state).toBe("deny");
    expect(ext[0].reason).toBe("No external tool");
    expect(warns).toHaveLength(0);

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("loads the README's top-level catch-all shorthand without degrading it", () => {
    // `"*": "allow"` as a bare string used to fail validation and silently
    // become ask-all, pushing every local read/write onto the ask path.
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({
        permission: {
          "*": "allow",
          path: { "*": "allow", "*.env*": { action: "deny", reason: "No dotenv" } },
        },
      }),
    );

    const { result: config, warns } = captureWarns(() => loadConfig(TMP_DIR, false, TMP_DIR));

    expect(config.surfaces.get("*")!.rules[0].state).toBe("allow");
    expect(config.surfaces.get("path")!.rules.map((r) => r.state)).toEqual(["allow", "deny"]);
    expect(warns).toHaveLength(0);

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
    writeFileSync(PROJECT_CONFIG, JSON.stringify({ permission: { bash: { "*": "allow" } } }));

    const { result: config, warns } = captureWarns(() => loadConfig(TMP_DIR, true, TMP_DIR));

    expect(warns.some((w) => w.includes(GLOBAL_CONFIG))).toBe(true);
    // Ask-all floor covers the catch-all surface and the path tools (which
    // never consult the catch-all in index.ts); bash falls to the catch-all.
    expect(config.surfaces.get("bash")).toBeUndefined();
    for (const surface of ["*", "path"]) {
      const rules = config.surfaces.get(surface)!.rules;
      expect(rules).toHaveLength(1);
      expect(rules[0].pattern.raw).toBe("*");
      expect(rules[0].state).toBe("ask");
    }
    expect(config.authorizerChain).toEqual([]);
    // Project rules were not merged on top of the floor
    expect(config.surfaces.get("*")!.rules).toHaveLength(1);

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("treats a non-object permission key as broken", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(GLOBAL_CONFIG, JSON.stringify({ permission: "allow" }));

    const { result: config, warns } = captureWarns(() => loadConfig(TMP_DIR, false, TMP_DIR));

    expect(warns.length).toBeGreaterThan(0);
    expect(config.surfaces.get("path")!.rules[0].state).toBe("ask");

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

    const { result: config, warns } = captureWarns(() => loadConfig(TMP_DIR, false, TMP_DIR));

    const rules = config.surfaces.get("bash")!.rules;
    expect(rules).toHaveLength(3);
    const ls = rules.find((r) => r.pattern.raw === "ls");
    expect(ls?.state).toBe("ask");
    const rm = rules.find((r) => r.pattern.raw === "rm *");
    expect(rm?.state).toBe("ask");
    const star = rules.find((r) => r.pattern.raw === "*");
    expect(star?.state).toBe("ask");
    expect(warns.length).toBeGreaterThanOrEqual(2);
    expect(warns.every((w) => w.includes(GLOBAL_CONFIG))).toBe(true);

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("treats invalid rule values as ask", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(GLOBAL_CONFIG, JSON.stringify({ permission: { bash: { ls: 42 } } }));

    const { result: config } = captureWarns(() => loadConfig(TMP_DIR, false, TMP_DIR));

    const rules = config.surfaces.get("bash")!.rules;
    expect(rules).toHaveLength(1);
    expect(rules[0].state).toBe("ask");

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("degrades an invalid bare string surface to ask-all", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(GLOBAL_CONFIG, JSON.stringify({ permission: { bash: "alow" } }));

    const { result: config, warns } = captureWarns(() => loadConfig(TMP_DIR, false, TMP_DIR));

    const bash = config.surfaces.get("bash")!.rules;
    expect(bash).toHaveLength(1);
    expect(bash[0].pattern.raw).toBe("*");
    expect(bash[0].state).toBe("ask");
    expect(warns.some((w) => w.includes('surface "bash"'))).toBe(true);

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("keeps ask-all for non-rule surface values", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(GLOBAL_CONFIG, JSON.stringify({ permission: { bash: 42 } }));

    const { result: config, warns } = captureWarns(() => loadConfig(TMP_DIR, false, TMP_DIR));

    const bash = config.surfaces.get("bash")!.rules;
    expect(bash).toHaveLength(1);
    expect(bash[0].pattern.raw).toBe("*");
    expect(bash[0].state).toBe("ask");
    expect(warns.some((w) => w.includes("ask-all"))).toBe(true);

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

    const { result: config, warns } = captureWarns(() => loadConfig(TMP_DIR, true, TMP_DIR));

    expect(warns.some((w) => w.includes(PROJECT_CONFIG))).toBe(true);
    const bash = config.surfaces.get("bash")!.rules;
    expect(bash).toHaveLength(2);
    expect(bash[0].pattern.raw).toBe("*");
    expect(bash[0].state).toBe("ask");

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("warns when the global config lacks a permission key", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(GLOBAL_CONFIG, JSON.stringify({ notPermission: true }));

    const { result: config, warns } = captureWarns(() => loadConfig(TMP_DIR, false, TMP_DIR));

    expect(warns.some((w) => w.includes('must be an object with a "permission" key'))).toBe(true);
    expect(config.surfaces.get("bash")).toBeUndefined();
    expect(config.authorizerChain).toEqual([]);

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("merges project-only surfaces alongside global surfaces", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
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
          path: { "*": "deny" },
        },
      }),
    );

    const config = loadConfig(TMP_DIR, true, TMP_DIR);
    const bashRules = config.surfaces.get("bash")!.rules;
    expect(bashRules).toHaveLength(1);
    const pathRules = config.surfaces.get("path")!.rules;
    expect(pathRules).toHaveLength(1);
    expect(pathRules[0].pattern.raw).toBe("*");
    expect(pathRules[0].state).toBe("deny");

    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("warns when authorizerChain is not an array", () => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    writeFileSync(
      GLOBAL_CONFIG,
      JSON.stringify({
        authorizerChain: "not-an-array",
        permission: {},
      }),
    );

    const { result: config, warns } = captureWarns(() => loadConfig(TMP_DIR, false, TMP_DIR));

    expect(warns.some((w) => w.includes("must be an array"))).toBe(true);
    expect(config.authorizerChain).toEqual([]);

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

    const { result: config } = captureWarns(() => loadConfig(TMP_DIR, false, TMP_DIR));

    expect(config.authorizerChain).toEqual(["auto-review"]);

    rmSync(TMP_DIR, { recursive: true, force: true });
  });
});
