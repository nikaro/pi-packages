import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { MachineLike, SandboxSpec } from "../src/runtime.ts";
import { ContainerSandbox } from "../src/runtime.ts";

type ExecResult = { exitCode: number; stdout: string; stderr: string };

function fakeMachine(
  exec?: (argv: string[], opts?: unknown) => Promise<ExecResult>,
  del?: () => Promise<void>,
): MachineLike {
  return {
    name: "fake",
    exec:
      exec ??
      (async () => ({
        exitCode: 0,
        stdout: "",
        stderr: "",
      })),
    execStream: async function* () {},
    readFile: async () => Buffer.alloc(0),
    writeFile: async () => {},
    delete: del ?? (async () => {}),
  } as unknown as MachineLike;
}

function makeSandbox(
  createFn?: () => Promise<MachineLike>,
  spec: Partial<SandboxSpec> = {},
): ContainerSandbox {
  return new ContainerSandbox(
    {
      image: "img:latest",
      localCwd: "/tmp/project",
      mounts: [],
      guestEnv: {},
      ports: [],
      init: [],
      ephemeralDirs: [],
      ...spec,
    },
    createFn ?? (async () => fakeMachine()),
  );
}

describe("ContainerSandbox lifecycle", () => {
  it("boots once and reuses the machine across ensure() calls", async () => {
    const create = vi.fn(async () => fakeMachine());
    const sandbox = makeSandbox(create);
    await sandbox.ensure();
    await sandbox.ensure();
    await sandbox.ensure();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("shares a single boot between concurrent ensure() calls", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const create = vi.fn(() => gate.then(() => fakeMachine()));
    const sandbox = makeSandbox(create);
    const first = sandbox.ensure();
    const second = sandbox.ensure();
    release();
    await Promise.all([first, second]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("retries the boot after a failure", async () => {
    const create = vi
      .fn()
      .mockRejectedValueOnce(new Error("engine down"))
      .mockResolvedValueOnce(fakeMachine());
    const sandbox = makeSandbox(create);
    await expect(sandbox.ensure()).rejects.toThrow("engine down");
    await sandbox.ensure();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("boots a fresh machine after restart() and deletes the old one", async () => {
    const deleted: string[] = [];
    let counter = 0;
    const create = vi.fn(async () => {
      counter++;
      const name = `machine-${counter}`;
      return fakeMachine(undefined, async () => {
        deleted.push(name);
      });
    });
    const sandbox = makeSandbox(create);
    await sandbox.ensure();
    await sandbox.restart();
    expect(create).toHaveBeenCalledTimes(2);
    expect(deleted).toEqual(["machine-1"]);
  });

  it("stop() deletes the machine and removes its ephemeral dirs", async () => {
    let deleted = false;
    const create = vi.fn(async () =>
      fakeMachine(undefined, async () => {
        deleted = true;
      }),
    );
    const dir = mkdtempSync(path.join(tmpdir(), "pi-container-ephemeral-"));
    writeFileSync(path.join(dir, "scratch"), "x");
    const sandbox = makeSandbox(create, { ephemeralDirs: [dir] });
    await sandbox.ensure();
    await sandbox.stop();
    expect(deleted).toBe(true);
    expect(readdirSync(path.dirname(dir)).includes(path.basename(dir))).toBe(false);
  });

  it("restart() wipes and recreates its ephemeral dirs for the new boot", async () => {
    const create = vi.fn(async () => fakeMachine());
    const dir = mkdtempSync(path.join(tmpdir(), "pi-container-ephemeral-"));
    writeFileSync(path.join(dir, "stale"), "x");
    const sandbox = makeSandbox(create, { ephemeralDirs: [dir] });
    await sandbox.ensure();
    writeFileSync(path.join(dir, "leftover"), "x");
    await sandbox.restart();
    expect(readdirSync(dir)).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("ContainerSandbox boot", () => {
  it("runs Smolfile init commands before probing the shell", async () => {
    const calls: string[][] = [];
    const create = vi.fn(async () =>
      fakeMachine(async (argv) => {
        calls.push(argv);
        // The image's bash only exists after the init command installs it.
        const init = argv[1] === "-lc" && argv[2] === "apk add bash";
        return { exitCode: 0, stdout: init ? "" : "/bin/bash", stderr: "" };
      }),
    );
    const sandbox = makeSandbox(create, { init: ["apk add bash"] });
    await sandbox.ensure();
    expect(calls[0]).toEqual(["sh", "-lc", "apk add bash"]);
    expect(calls[1]).toEqual(["sh", "-lc", 'printf "%s" "$(command -v bash || true)"']);
    expect(sandbox.shellPath).toBe("/bin/bash");
  });

  it("fails the boot when an init command fails", async () => {
    const create = vi.fn(async () =>
      fakeMachine(async (argv) =>
        argv[1] === "-lc" && argv[2] === "false"
          ? { exitCode: 1, stdout: "", stderr: "nope" }
          : { exitCode: 0, stdout: "", stderr: "" },
      ),
    );
    const sandbox = makeSandbox(create, { init: ["true", "false"] });
    await expect(sandbox.ensure()).rejects.toThrow("init command failed: false\nnope");
  });

  it("keeps /bin/sh when the image has no bash", async () => {
    const create = vi.fn(async () =>
      fakeMachine(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
    );
    const sandbox = makeSandbox(create);
    await sandbox.ensure();
    expect(sandbox.shellPath).toBe("/bin/sh");
  });
});

describe("ContainerSandbox exec", () => {
  it("passes argv, workdir, env and user to the machine", async () => {
    const exec = vi.fn(async () => ({ exitCode: 0, stdout: "out", stderr: "" }));
    const sandbox = makeSandbox(
      async () =>
        fakeMachine(exec as unknown as (argv: string[], opts?: unknown) => Promise<ExecResult>),
      { guestEnv: { SMOL_ENV: "1" }, user: "1001:1001" },
    );
    const result = await sandbox.exec(["echo", "hi"], {
      cwd: "/tmp/project/sub",
      env: { FORWARDED: "yes" },
    });
    expect(result).toEqual({ exitCode: 0, stdout: "out", stderr: "" });
    expect(exec).toHaveBeenCalledWith(
      ["echo", "hi"],
      expect.objectContaining({
        workdir: "/tmp/project/sub",
        env: { SMOL_ENV: "1", FORWARDED: "yes" },
        user: "1001:1001",
      }),
    );
  });

  it("resolves an aborted command with exit code 143", async () => {
    const controller = new AbortController();
    const create = vi.fn(async () =>
      fakeMachine(async (_argv, opts) => {
        // The SDK rejects with the signal's reason, already-aborted included.
        const options = opts as { signal?: AbortSignal } | undefined;
        if (options?.signal?.aborted) throw options.signal.reason;
        return { exitCode: 0, stdout: "", stderr: "" };
      }),
    );
    const sandbox = makeSandbox(create);
    controller.abort();
    const result = await sandbox.exec(["sleep", "100"], { abortSignal: controller.signal });
    expect(result.exitCode).toBe(143);
  });

  it("retries once on a stale machine error after restarting", async () => {
    let boot = 0;
    const create = vi.fn(async () => {
      boot++;
      return fakeMachine(async (argv) => {
        // The boot's shell probe also goes through exec; only the user
        // command's failure triggers the retry.
        if (argv[0] !== "echo") return { exitCode: 0, stdout: "", stderr: "" };
        if (boot === 1) {
          throw Object.assign(new Error("gone"), { code: "INTERRUPTED" });
        }
        return { exitCode: 0, stdout: "recovered", stderr: "" };
      });
    });
    const sandbox = makeSandbox(create);
    const result = await sandbox.execWithRestart(["echo", "hi"]);
    expect(boot).toBe(2);
    expect(result.stdout).toBe("recovered");
  });

  it("propagates non-stale exec failures", async () => {
    const create = vi.fn(async () =>
      fakeMachine(async () => {
        throw new Error("command exploded");
      }),
    );
    const sandbox = makeSandbox(create);
    await expect(sandbox.exec(["false"])).rejects.toThrow("command exploded");
  });

  it("streams stdout and stderr chunks through onData", async () => {
    const create = vi.fn(async () => {
      const machine = fakeMachine();
      machine.execStream = async function* () {
        yield { kind: "stdout", data: "hello " };
        yield { kind: "stderr", data: "warn" };
        yield { kind: "stdout", data: "world" };
        yield { kind: "exit", exitCode: 3 };
      } as MachineLike["execStream"];
      return machine;
    });
    const sandbox = makeSandbox(create);
    const chunks: string[] = [];
    const result = await sandbox.exec(["echo", "hi"], {
      onData: (data) => chunks.push(data.toString("utf8")),
    });
    expect(chunks.join("")).toBe("hello warnworld");
    expect(result).toEqual({ exitCode: 3, stdout: "hello world", stderr: "warn" });
  });
});

describe("ContainerSandbox file transfers", () => {
  it("reads and writes through the machine's file API", async () => {
    const reads: string[] = [];
    const writes: Array<[string, string]> = [];
    const create = vi.fn(async () => {
      const machine = fakeMachine();
      machine.readFile = async (filePath: string) => {
        reads.push(filePath);
        return Buffer.from("contents");
      };
      machine.writeFile = async (filePath: string, data: string | Uint8Array) => {
        writes.push([filePath, data.toString()]);
      };
      return machine;
    });
    const sandbox = makeSandbox(create);
    const contents = await sandbox.readFile("/tmp/project/file.txt");
    await sandbox.writeFile("/tmp/project/file.txt", "new contents");
    expect(contents.toString()).toBe("contents");
    expect(reads).toEqual(["/tmp/project/file.txt"]);
    expect(writes).toEqual([["/tmp/project/file.txt", "new contents"]]);
  });

  it("wraps file transfer failures with the path", async () => {
    const create = vi.fn(async () => {
      const machine = fakeMachine();
      machine.readFile = async () => {
        throw Object.assign(new Error("no such file"), { code: "NOT_FOUND" });
      };
      machine.writeFile = async () => {
        throw Object.assign(new Error("disk full"), { code: "STORAGE_ERROR" });
      };
      return machine;
    });
    const sandbox = makeSandbox(create);
    await expect(sandbox.readFile("/tmp/project/missing")).rejects.toThrow(
      "unable to read /tmp/project/missing: no such file",
    );
    await expect(sandbox.writeFile("/tmp/project/full", "x")).rejects.toThrow(
      "unable to write /tmp/project/full: disk full",
    );
  });
});
