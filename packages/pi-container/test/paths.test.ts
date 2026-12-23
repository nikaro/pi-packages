import { describe, expect, it } from "vitest";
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
  it("maps the working directory to itself", () => {
    expect(toGuestPath(CWD, CWD)).toBe(CWD);
    expect(toGuestPath(CWD, ".")).toBe(CWD);
    expect(toGuestPath(CWD, "")).toBe(CWD);
  });

  it("maps relative paths under the working directory and keeps absolute paths as-is", () => {
    expect(toGuestPath(CWD, "src/index.ts")).toBe(`${CWD}/src/index.ts`);
    expect(toGuestPath(CWD, `${CWD}/src/index.ts`)).toBe(`${CWD}/src/index.ts`);
  });

  it("keeps a leading @ as part of the path, like pi's file tools", () => {
    expect(toGuestPath(CWD, "@src/index.ts")).toBe(`${CWD}/@src/index.ts`);
  });

  it("maps paths outside the workspace to the isolated guest root", () => {
    expect(toGuestPath(CWD, "/etc/passwd")).toBe("/etc/passwd");
    expect(toGuestPath(CWD, "../other/file")).toBe("/home/user/other/file");
  });
});

describe("toolPathToGuest", () => {
  it("normalizes host spellings of workspace files to POSIX", () => {
    expect(toolPathToGuest(CWD, `${CWD}/src/index.ts`)).toBe(`${CWD}/src/index.ts`);
    expect(toolPathToGuest(CWD, CWD)).toBe(CWD);
  });

  it("leaves paths pi passes as written untouched", () => {
    expect(toolPathToGuest(CWD, "src/index.ts")).toBe("src/index.ts");
    expect(toolPathToGuest(CWD, "@src/index.ts")).toBe("@src/index.ts");
    expect(toolPathToGuest(CWD, `@${CWD}/src/index.ts`)).toBe(`@${CWD}/src/index.ts`);
    expect(toolPathToGuest(CWD, "/etc/passwd")).toBe("/etc/passwd");
    expect(toolPathToGuest(CWD, "/pi/package/README.md")).toBe("/pi/package/README.md");
  });

  it("leaves paths outside the workspace untouched", () => {
    expect(toolPathToGuest(CWD, "/etc/passwd")).toBe("/etc/passwd");
    expect(toolPathToGuest(CWD, "../other/file")).toBe("../other/file");
  });
});

describe("hostPathToGuest", () => {
  it("returns the host path unchanged as a POSIX path", () => {
    expect(hostPathToGuest(CWD, "/etc/passwd")).toBe("/etc/passwd");
    expect(hostPathToGuest(CWD, `${CWD}/src/index.ts`)).toBe(`${CWD}/src/index.ts`);
  });
});
