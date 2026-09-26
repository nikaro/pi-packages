import { describe, expect, it } from "vitest";

import {
  observationToDropperLine,
  reflectionCoverageMap,
  reflectionCoverageTierForCount,
} from "../src/agents/dropper/coverage.ts";
import { observation, reflection } from "./fixtures/session.ts";

describe("V3 dropper reflection coverage helpers", () => {
  it("maps support counts to deterministic coverage tiers", () => {
    expect(reflectionCoverageTierForCount(0)).toBe("none");
    expect(reflectionCoverageTierForCount(1)).toBe("partial");
    expect(reflectionCoverageTierForCount(2)).toBe("strong");
    expect(reflectionCoverageTierForCount(10)).toBe("strong");
  });

  it("computes none, partial, and strong coverage from reflection support ids", () => {
    const none = observation("aaaaaaaaaaaa");
    const partial = observation("bbbbbbbbbbbb");
    const strong = observation("cccccccccccc");
    const coverage = reflectionCoverageMap(
      [none, partial, strong],
      [
        reflection("rrrrrrrrrrr1", ["bbbbbbbbbbbb", "cccccccccccc"]),
        reflection("rrrrrrrrrrr2", ["cccccccccccc", "cccccccccccc"]),
      ],
    );

    expect(coverage.get("aaaaaaaaaaaa")).toBe("none");
    expect(coverage.get("bbbbbbbbbbbb")).toBe("partial");
    expect(coverage.get("cccccccccccc")).toBe("strong");
  });

  it("renders model-facing observation lines with coverage evidence only", () => {
    const line = observationToDropperLine(
      observation("aaaaaaaaaaaa", { relevance: "critical", content: "Important fact" }),
      "strong",
    );

    expect(line).toContain("[aaaaaaaaaaaa]");
    expect(line).toContain("[critical]");
    expect(line).toContain("[coverage: strong]");
    expect(line).toContain("Important fact");
    expect(line).not.toContain("drop-priority");
    expect(line).not.toContain("drop-resistance");
  });
});
