import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  DEFAULT_IMAGE,
  DEFAULT_SMOLFILE,
  loadSmolfile,
  parseSmolfile,
  expandHostVars,
} from "../src/smolfile.ts";

const TMP_DIR = path.join(tmpdir(), "pi-container-smolfile-test");

afterAll(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});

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

function writeSmolfile(content: string): string {
  rmSync(TMP_DIR, { recursive: true, force: true });
  mkdirSync(TMP_DIR, { recursive: true });
  const file = path.join(TMP_DIR, "Smolfile");
  writeFileSync(file, content);
  return file;
}

describe("expandHostVars", () => {
  it("expands $VAR, ${VAR}, keeps $$ literal, and drops unset vars", () => {
    const env = { HOME: "/Users/me", EMPTY: "" };
    expect(expandHostVars("$HOME/src", env)).toBe("/Users/me/src");
    expect(expandHostVars("${HOME}/src", env)).toBe("/Users/me/src");
    expect(expandHostVars("$$/literal", env)).toBe("$/literal");
    expect(expandHostVars("$MISSING/x", env)).toBe("/x");
    expect(expandHostVars("$EMPTY/x", env)).toBe("/x");
  });
});

describe("loadSmolfile", () => {
  it("maps the workload, resources and egress keys onto the spec", () => {
    const file = writeSmolfile(`
image = "node:22-alpine"
cpus = 2
memory = 2048
storage = 40
overlay = 4
net = false
gpu = true
gpu_vram = 2048
cuda = true
net_backend = "virtio-net"
disk_durability = "deferred"
user = "1001:1001"

[network]
allow_hosts = ["pypi.org", "api.example.com"]
allow_cidrs = ["10.0.0.0/8"]
`);
    const spec = loadSmolfile(file, {});
    expect(spec.image).toBe("node:22-alpine");
    expect(spec.user).toBe("1001:1001");
    expect(spec.resources).toEqual({
      cpus: 2,
      memoryMb: 2048,
      storageGb: 40,
      overlayGb: 4,
      network: false,
      gpu: true,
      gpuVramMib: 2048,
      cuda: true,
      networkBackend: "virtio-net",
      diskDurability: "deferred",
      allowHosts: ["pypi.org", "api.example.com"],
      allowCidrs: ["10.0.0.0/8"],
    });
  });

  it("maps env, volumes (with host variable expansion), ports and init", () => {
    const file = writeSmolfile(`
env = ["DEBUG=1", "TOKEN=abc"]
volumes = ["$HOME/work:/work:ro", "~/proj:/proj"]
ports = ["8080", "8081:80", "5173-5174:6173-6174"]
init = ["apk add curl", "npm i -g pnpm"]
`);
    const spec = loadSmolfile(file, { HOME: "/Users/me" });
    expect(spec.guestEnv).toEqual({ DEBUG: "1", TOKEN: "abc" });
    expect(spec.mounts).toEqual(["/Users/me/work:/work:ro", "~/proj:/proj"]);
    expect(spec.ports).toEqual([
      { host: 8080, guest: 8080 },
      { host: 8081, guest: 80 },
      { host: 5173, guest: 6173 },
      { host: 5174, guest: 6174 },
    ]);
    expect(spec.init).toEqual(["apk add curl", "npm i -g pnpm"]);
  });

  it("warns on unknown keys and ignores them", () => {
    const file = writeSmolfile(`
image = "alpine:3.20"
entrypoint = ["/app/run"]
cmd = ["serve"]
stop_on_exit = true

[dev]
volumes = ["./src:/app"]

[health]
retries = 3
`);
    const { result, warns } = captureWarns(() => loadSmolfile(file, {}));
    expect(result.image).toBe("alpine:3.20");
    expect(result.mounts).toEqual([]);
    expect(warns.map((w) => w)).toEqual([
      expect.stringContaining('ignoring Smolfile key "entrypoint"'),
      expect.stringContaining('ignoring Smolfile key "cmd"'),
      expect.stringContaining('ignoring Smolfile key "stop_on_exit"'),
      expect.stringContaining('ignoring Smolfile key "dev"'),
      expect.stringContaining('ignoring Smolfile key "health"'),
    ]);
  });

  it("warns and ignores keys with the wrong type", () => {
    const file = writeSmolfile(`
cpus = "two"
net = 1
env = ["BROKEN", "=NOKEY", "OK=1"]
volumes = "nope"
`);
    const { result, warns } = captureWarns(() => loadSmolfile(file, {}));
    expect(result.resources).toEqual({});
    expect(result.guestEnv).toEqual({ OK: "1" });
    expect(result.mounts).toEqual([]);
    expect(warns.some((w) => w.includes('"cpus"'))).toBe(true);
    expect(warns.some((w) => w.includes('"net"'))).toBe(true);
    expect(warns.filter((w) => w.includes("env entry")).length).toBe(2);
    expect(warns.some((w) => w.includes('"volumes"'))).toBe(true);
  });

  it("throws on a volume without a host path", () => {
    const file = writeSmolfile(`volumes = ["/machine/disk/dir"]`);
    expect(() => loadSmolfile(file, {})).toThrow('volume "/machine/disk/dir" has no host path');
  });

  it("throws on an egress policy it cannot honor", () => {
    for (const key of [
      "block_private",
      "deny_cidrs",
      "allow_udp",
      "extra_ca_roots",
      "allow_host_patterns",
    ]) {
      const file = writeSmolfile(`[network]\n${key} = ["x"]\n`);
      expect(() => loadSmolfile(file, {})).toThrow(`[network] "${key}" cannot be honored`);
    }
  });

  it("throws on UDP port mappings and mismatched range lengths", () => {
    const udp = writeSmolfile(`ports = ["8080/udp"]`);
    expect(() => loadSmolfile(udp, {})).toThrow("UDP port mapping");

    const mismatch = writeSmolfile(`ports = ["5173-5175:6173-6174"]`);
    expect(() => loadSmolfile(mismatch, {})).toThrow("port range lengths differ");

    const invalid = writeSmolfile(`ports = ["99999"]`);
    expect(() => loadSmolfile(invalid, {})).toThrow('invalid port "99999"');
  });

  it("throws on invalid TOML", () => {
    const bad = writeSmolfile(`image = `);
    expect(() => loadSmolfile(bad, {})).toThrow("invalid TOML");
  });

  it("throws with the path when the file is unreadable", () => {
    expect(() => loadSmolfile(path.join(TMP_DIR, "missing.toml"), {})).toThrow(
      "unable to read Smolfile",
    );
  });
});

describe("default Smolfile", () => {
  const file = fileURLToPath(new URL("../Smolfile", import.meta.url));

  it("declares the machine pi-container runs without configuration", () => {
    const builtIn = parseSmolfile(DEFAULT_SMOLFILE, "built-in default", {});
    expect(builtIn.image).toBe(DEFAULT_IMAGE);
    expect(builtIn.resources).toEqual({ network: true });
    expect(builtIn.guestEnv).toEqual({});
    expect(builtIn.user).toBeUndefined();
    // Workspace, package, temp and skill mounts are added by the sandbox
    // itself; the default declaration must not carry its own.
    expect(builtIn.mounts).toEqual([]);
    expect(builtIn.init).toEqual([]);
    expect(builtIn.ports).toEqual([]);
  });

  it("stays in sync with the shipped Smolfile", () => {
    const { result: fromFile, warns } = captureWarns(() => loadSmolfile(file, {}));
    expect(warns).toEqual([]);
    expect(fromFile).toEqual(parseSmolfile(DEFAULT_SMOLFILE, "built-in default", {}));
  });
});
