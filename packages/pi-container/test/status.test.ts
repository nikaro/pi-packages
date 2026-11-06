import { describe, expect, it } from "vitest";
import { containerStatusText, isStaleContainerError } from "../src/runtime.ts";

describe("containerStatusText", () => {
  it("shows a green closed lock with the container name", () => {
    expect(containerStatusText("pi-container-abcdef12")).toBe(
      "\x1b[32m\uf023 pi-container-abcdef12\x1b[39m",
    );
  });
});

describe("isStaleContainerError", () => {
  it("detects the container runtime going away", () => {
    expect(isStaleContainerError("container", 'Error: invalidArgument: "no such container"')).toBe(
      true,
    );
    expect(isStaleContainerError("container", "Error: container pi-x is not running")).toBe(true);
    expect(isStaleContainerError("container", "Error: the container service is not running")).toBe(
      true,
    );
  });

  it("detects the docker runtime going away", () => {
    expect(
      isStaleContainerError("docker", "Error response from daemon: No such container: x"),
    ).toBe(true);
    expect(
      isStaleContainerError(
        "docker",
        "Cannot connect to the Docker daemon at unix:///run/docker.sock",
      ),
    ).toBe(true);
  });

  it("ignores command failures", () => {
    expect(isStaleContainerError("docker", "cat: can't open 'missing.txt': No such file")).toBe(
      false,
    );
    expect(isStaleContainerError("container", "")).toBe(false);
  });
});
