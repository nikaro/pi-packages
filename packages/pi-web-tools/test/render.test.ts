import { describe, expect, it } from "vitest";
import type { AgentToolResult, Theme } from "@earendil-works/pi-coding-agent";
import { renderToolError } from "../index.ts";

// Passthrough theme: strip styling so assertions see plain text.
const theme = { fg: (_c: string, text: string) => text } as unknown as Theme;

const errorResult = {
  content: [{ type: "text" as const, text: "Fetch failed with status code: 404" }],
  // pi's agent core builds error results with an empty (truthy) details object.
  details: {},
} as unknown as AgentToolResult;

function rendered(result: AgentToolResult, expanded: boolean): string {
  return renderToolError(result, expanded, theme, "Fetch failed").render(120).join("\n");
}

describe("renderToolError", () => {
  it("shows the label without the error message when collapsed", () => {
    const text = rendered(errorResult, false);
    expect(text).toContain("Fetch failed");
    expect(text).not.toContain("404");
    expect(text).not.toContain("undefined");
  });

  it("shows the failure message from content when expanded", () => {
    expect(rendered(errorResult, true)).toContain("Fetch failed with status code: 404");
  });

  it("renders no undefined when content is empty", () => {
    const empty = { content: [], details: {} } as unknown as AgentToolResult;
    expect(rendered(empty, true)).not.toContain("undefined");
  });
});
