import { describe, expect, it } from "vitest";
import { agentsMdHeadings, insertIntoAgentsMd } from "../src/agents-md.ts";

describe("agentsMdHeadings", () => {
  it("lists headings in order", () => {
    const content = "# Title\n\n## Build\n\nbody\n\n### Deep\n\n## Testing\n";
    expect(agentsMdHeadings(content)).toEqual(["Title", "Build", "Deep", "Testing"]);
  });

  it("returns nothing for an empty document", () => {
    expect(agentsMdHeadings("")).toEqual([]);
  });
});

describe("insertIntoAgentsMd", () => {
  it("appends flat lines to the end of the file", () => {
    const content = "# Rules\n\nBe brief.\n";
    const result = insertIntoAgentsMd(content, ["Use pnpm."], null);
    expect(result).toBe("# Rules\n\nBe brief.\n\nUse pnpm.\n");
  });

  it("inserts at the end of the matched section, before the next heading", () => {
    const content = "## Build\n\nUse pnpm.\n\n## Testing\n\nRun vitest.\n";
    const result = insertIntoAgentsMd(content, ["Never use npm."], "Build");
    expect(result).toBe("## Build\n\nUse pnpm.\nNever use npm.\n\n## Testing\n\nRun vitest.\n");
  });

  it("attaches the rule to the chosen section before its subsections", () => {
    const content = "## Build\n\n### Tooling\n\npnpm only.\n\n## Testing\n";
    const result = insertIntoAgentsMd(content, ["Added rule."], "Build");
    expect(result).toBe("## Build\nAdded rule.\n\n### Tooling\n\npnpm only.\n\n## Testing\n");
  });

  it("appends an unknown heading as a new section at the end", () => {
    const content = "## Build\n\nUse pnpm.\n";
    const result = insertIntoAgentsMd(content, ["Rotate logs weekly."], "Operations");
    expect(result).toBe("## Build\n\nUse pnpm.\n\n## Operations\nRotate logs weekly.\n");
  });

  it("creates a fresh document from empty content", () => {
    expect(insertIntoAgentsMd("", ["Use pnpm."], "Build")).toBe("## Build\nUse pnpm.\n");
    expect(insertIntoAgentsMd("", ["Use pnpm."], null)).toBe("Use pnpm.\n");
  });

  it("inserts into a section that reaches end of file without trailing blanks", () => {
    const content = "## Build\n\nUse pnpm.";
    const result = insertIntoAgentsMd(content, ["No npm."], "Build");
    expect(result).toBe("## Build\n\nUse pnpm.\nNo npm.\n");
  });

  it("preserves unrelated content byte for byte", () => {
    const content = "# Title\n\n## One\n\nfirst\n\n## Two\n\nsecond\n\n## Three\n\nthird\n";
    const result = insertIntoAgentsMd(content, ["new"], "Two");
    expect(result).toBe(
      "# Title\n\n## One\n\nfirst\n\n## Two\n\nsecond\nnew\n\n## Three\n\nthird\n",
    );
  });
});
