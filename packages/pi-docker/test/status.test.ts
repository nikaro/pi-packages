import { describe, expect, it } from "vitest";
import { containerStatusText, isStaleContainerError } from "../index.ts";

describe("containerStatusText", () => {
  it("shows a green closed lock with the container name", () => {
    expect(containerStatusText("pi-docker-abcdef12")).toBe(
      "\x1b[32m\uf023 pi-docker-abcdef12\x1b[39m",
    );
  });
});

describe("isStaleContainerError", () => {
  it("detects missing and stopped containers and a dead daemon", () => {
    expect(
      isStaleContainerError("Error response from daemon: No such container: pi-docker-abc"),
    ).toBe(true);
    expect(
      isStaleContainerError("Error response from daemon: Container pi-docker-abc is not running"),
    ).toBe(true);
    expect(
      isStaleContainerError("Cannot connect to the Docker daemon at unix:///var/run/docker.sock"),
    ).toBe(true);
  });

  it("ignores command failures", () => {
    expect(isStaleContainerError("cat: can't open 'missing.txt': No such file or directory")).toBe(
      false,
    );
    expect(isStaleContainerError("")).toBe(false);
  });
});
