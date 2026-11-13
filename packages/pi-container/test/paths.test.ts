import { describe, expect, it } from "vitest";
import { nodeModulesShadowHostPath } from "../src/env.ts";
import { hostPathToGuest, isInsideHostPath, toGuestPath, toolPathToGuest } from "../src/paths.ts";

const CWD = "/home/user/project";

describe("isInsideHostPath", () => {
  it("accepts the root itself and nested paths", () => {
    expect(isInsideHostPath(CWD, CWD)).toBe(true);
    expect(isInsideHostPath(CWD, `${CWD}/src/index.ts`)).toBe(true);
  });

  it("rejects parent and unrelated absolute paths", () => {
    expect(isInsideHostPath(CWD, "/home/user/other")).toBe(false);
    expect(isInsideHostPath(CWD, "/etc/passwd")).toBe(false);
    expect(isInsideHostPath(CWD, `${CWD}/../secret`)).toBe(false);
  });
});

describe("toGuestPath", () => {
  it("maps the working directory to the guest workspace root", () => {
    expect(toGuestPath(CWD, CWD)).toBe("/workspace");
    expect(toGuestPath(CWD, ".")).toBe("/workspace");
    expect(toGuestPath(CWD, "")).toBe("/workspace");
  });

  it("maps relative and in-workspace absolute paths under /workspace", () => {
    expect(toGuestPath(CWD, "src/index.ts")).toBe("/workspace/src/index.ts");
    expect(toGuestPath(CWD, "@src/index.ts")).toBe("/workspace/src/index.ts");
    expect(toGuestPath(CWD, `${CWD}/src/index.ts`)).toBe("/workspace/src/index.ts");
  });

  it("maps paths outside the workspace to the isolated guest root", () => {
    expect(toGuestPath(CWD, "/etc/passwd")).toBe("/etc/passwd");
    expect(toGuestPath(CWD, "../other/file")).toBe("/other/file");
  });
});

describe("toolPathToGuest", () => {
  it("rewrites host spellings of workspace files, with or without the @ prefix", () => {
    expect(toolPathToGuest(CWD, `${CWD}/src/index.ts`)).toBe("/workspace/src/index.ts");
    expect(toolPathToGuest(CWD, `@${CWD}/src/index.ts`)).toBe("/workspace/src/index.ts");
    expect(toolPathToGuest(CWD, CWD)).toBe("/workspace");
  });

  it("leaves spellings that already resolve inside the container untouched", () => {
    expect(toolPathToGuest(CWD, "src/index.ts")).toBe("src/index.ts");
    expect(toolPathToGuest(CWD, "@src/index.ts")).toBe("@src/index.ts");
    expect(toolPathToGuest(CWD, "/workspace/src/index.ts")).toBe("/workspace/src/index.ts");
    expect(toolPathToGuest(CWD, "/pi/package/README.md")).toBe("/pi/package/README.md");
  });

  it("leaves paths outside the workspace untouched", () => {
    expect(toolPathToGuest(CWD, "/etc/passwd")).toBe("/etc/passwd");
    expect(toolPathToGuest(CWD, "../other/file")).toBe("../other/file");
  });
});

describe("hostPathToGuest", () => {
  it("returns the host path unchanged when outside the workspace", () => {
    expect(hostPathToGuest(CWD, "/etc/passwd")).toBe("/etc/passwd");
  });
});

describe("nodeModulesShadowHostPath", () => {
  it("is deterministic per workspace and scoped under the agent dir", () => {
    const first = nodeModulesShadowHostPath(CWD, "/home/user/.pi/agent");
    expect(nodeModulesShadowHostPath(CWD, "/home/user/.pi/agent")).toBe(first);
    expect(first.startsWith("/home/user/.pi/agent/container/")).toBe(true);
    expect(first.endsWith("/node_modules")).toBe(true);
  });

  it("separates distinct workspaces", () => {
    expect(nodeModulesShadowHostPath("/home/user/project", "/home/user/.pi/agent")).not.toBe(
      nodeModulesShadowHostPath("/home/user/other", "/home/user/.pi/agent"),
    );
  });
});
