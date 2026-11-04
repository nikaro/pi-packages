import { describe, expect, it } from "vitest";
import { resolveImageSelector, resolveRegistryUrl } from "../index.ts";

describe("resolveImageSelector", () => {
  it("prefers PI_GONDOLIN_IMAGE over the setting", () => {
    expect(
      resolveImageSelector(
        { PI_GONDOLIN_IMAGE: "env-image:1" },
        { gondolinImage: "settings-image:2" },
      ),
    ).toBe("env-image:1");
  });

  it("falls back to the gondolinImage setting", () => {
    expect(resolveImageSelector({}, { gondolinImage: "settings-image:2" })).toBe(
      "settings-image:2",
    );
  });

  it("ignores blank values", () => {
    expect(
      resolveImageSelector({ PI_GONDOLIN_IMAGE: "  " }, { gondolinImage: " " }),
    ).toBeUndefined();
    expect(resolveImageSelector({}, { gondolinImage: 42 })).toBeUndefined();
  });

  it("returns undefined when neither is set, letting Gondolin's default apply", () => {
    expect(resolveImageSelector({}, {})).toBeUndefined();
  });
});

describe("resolveRegistryUrl", () => {
  it("prefers PI_GONDOLIN_IMAGE_REGISTRY_URL over the setting", () => {
    expect(
      resolveRegistryUrl(
        { PI_GONDOLIN_IMAGE_REGISTRY_URL: "https://example.com/env.json" },
        { gondolinImageRegistryUrl: "https://example.com/settings.json" },
      ),
    ).toBe("https://example.com/env.json");
  });

  it("falls back to the gondolinImageRegistryUrl setting", () => {
    expect(
      resolveRegistryUrl({}, { gondolinImageRegistryUrl: "https://example.com/settings.json" }),
    ).toBe("https://example.com/settings.json");
  });

  it("ignores blank and non-string values", () => {
    expect(
      resolveRegistryUrl(
        { PI_GONDOLIN_IMAGE_REGISTRY_URL: " " },
        { gondolinImageRegistryUrl: " " },
      ),
    ).toBeUndefined();
    expect(resolveRegistryUrl({}, { gondolinImageRegistryUrl: 42 })).toBeUndefined();
    expect(resolveRegistryUrl({}, {})).toBeUndefined();
  });
});
