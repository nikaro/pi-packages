import { describe, expect, it } from "vitest";
import { containerEnvArgs, sanitizeContainerEnv } from "../index.ts";

describe("sanitizeContainerEnv", () => {
  it("drops non-string values and passes strings through", () => {
    expect(sanitizeContainerEnv(undefined)).toBeUndefined();
    expect(sanitizeContainerEnv({ API_KEY: "k", COUNT: 3 as unknown as string })).toEqual({
      API_KEY: "k",
    });
  });

  it("pins TMPDIR and HOME and drops host shell state and XDG_* overrides", () => {
    expect(
      sanitizeContainerEnv(
        {
          HOME: "/Users/nicolas",
          PATH: "/opt/homebrew/bin:/usr/bin",
          PWD: "/Users/nicolas/project",
          OLDPWD: "/Users/nicolas",
          SHELL: "/bin/zsh",
          SHLVL: "2",
          TMPDIR: "/var/folders/11/abc/T/",
          XDG_CACHE_HOME: "/Users/nicolas/.cache",
          XDG_DATA_HOME: "/Users/nicolas/.local/share",
          EDITOR: "vim",
        },
        "/root",
      ),
    ).toEqual({ HOME: "/root", TMPDIR: "/tmp", EDITOR: "vim" });
  });

  it("defaults the guest home to /root", () => {
    expect(sanitizeContainerEnv({ HOME: "/Users/nicolas" })).toEqual({ HOME: "/root" });
  });
});

describe("containerEnvArgs", () => {
  it("returns no -e flags for an undefined env", () => {
    expect(containerEnvArgs(undefined)).toEqual([]);
  });

  it("serializes sanitized entries as -e key=value pairs", () => {
    expect(containerEnvArgs({ EDITOR: "vim", PATH: "/usr/bin" })).toEqual(["-e", "EDITOR=vim"]);
  });
});
