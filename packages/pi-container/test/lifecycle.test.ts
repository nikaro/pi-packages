import { describe, expect, it, vi } from "vitest";
import { ContainerSandbox } from "../src/runtime.ts";

function makeSandbox(boot: () => Promise<void>): ContainerSandbox {
  return new ContainerSandbox("container", "img:latest", "/tmp/project", boot);
}

describe("ContainerSandbox lifecycle", () => {
  it("boots once and reuses the container across ensure() calls", async () => {
    const boot = vi.fn(async () => {});
    const sandbox = makeSandbox(boot);
    await sandbox.ensure();
    await sandbox.ensure();
    await sandbox.ensure();
    expect(boot).toHaveBeenCalledTimes(1);
  });

  it("shares a single boot between concurrent ensure() calls", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const boot = vi.fn(() => gate);
    const sandbox = makeSandbox(boot);
    const first = sandbox.ensure();
    const second = sandbox.ensure();
    release();
    await Promise.all([first, second]);
    expect(boot).toHaveBeenCalledTimes(1);
  });

  it("retries the boot after a failure", async () => {
    const boot = vi
      .fn()
      .mockRejectedValueOnce(new Error("daemon down"))
      .mockResolvedValueOnce(undefined);
    const sandbox = makeSandbox(boot);
    await expect(sandbox.ensure()).rejects.toThrow("daemon down");
    await sandbox.ensure();
    expect(boot).toHaveBeenCalledTimes(2);
  });

  it("boots a fresh container after restart()", async () => {
    const boot = vi.fn(async () => {});
    const sandbox = makeSandbox(boot);
    await sandbox.ensure();
    await sandbox.restart();
    expect(boot).toHaveBeenCalledTimes(2);
  });
});
