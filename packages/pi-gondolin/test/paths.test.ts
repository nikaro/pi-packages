import { describe, expect, it } from "vitest";
import { hostPathToGuest, isInsideHostPath, sanitizeEnv, toGuestPath } from "../index.ts";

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

describe("hostPathToGuest", () => {
  it("returns the host path unchanged when outside the workspace", () => {
    expect(hostPathToGuest(CWD, "/etc/passwd")).toBe("/etc/passwd");
  });
});

describe("sanitizeEnv", () => {
  it("drops non-string values and passes strings through", () => {
    expect(sanitizeEnv(undefined)).toBeUndefined();
    expect(sanitizeEnv({ HOME: "/home/user", COUNT: 3 as unknown as string })).toEqual({
      HOME: "/home/user",
    });
  });
});
