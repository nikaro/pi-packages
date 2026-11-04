import { describe, expect, it } from "vitest";
import { dockerEnvArgs, sanitizeDockerEnv } from "../index.ts";

describe("sanitizeDockerEnv", () => {
  it("drops non-string values and passes strings through", () => {
    expect(sanitizeDockerEnv(undefined)).toBeUndefined();
    expect(sanitizeDockerEnv({ API_KEY: "k", COUNT: 3 as unknown as string })).toEqual({
      API_KEY: "k",
    });
  });

  it("pins TMPDIR and HOME and drops host shell state and XDG_* overrides", () => {
    expect(
      sanitizeDockerEnv(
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
    expect(sanitizeDockerEnv({ HOME: "/Users/nicolas" })).toEqual({ HOME: "/root" });
  });
});

describe("dockerEnvArgs", () => {
  it("returns no -e flags for an undefined env", () => {
    expect(dockerEnvArgs(undefined)).toEqual([]);
  });

  it("serializes sanitized entries as -e key=value pairs", () => {
    expect(dockerEnvArgs({ EDITOR: "vim", PATH: "/usr/bin" })).toEqual(["-e", "EDITOR=vim"]);
  });
});
