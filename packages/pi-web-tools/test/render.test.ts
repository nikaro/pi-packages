import { describe, expect, it } from "vitest";
import {
  type AgentToolResult,
  type KeybindingHints,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { renderResultBody, renderToolError } from "../index.ts";

// Passthrough theme: strip styling so assertions see plain text.
const theme = { fg: (_c: string, text: string) => text } as unknown as Theme;

// Fake of the host-injected keybinding formatter.
const hints: KeybindingHints = {
  keyText: () => "ctrl+o",
  keyHint: (_id, description) => `ctrl+o ${description}`,
};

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

describe("renderResultBody", () => {
  const okResult = {
    content: [{ type: "text" as const, text: "line one\nline two\nline three" }],
    details: {},
  } as unknown as AgentToolResult;

  function body(result: AgentToolResult, expanded: boolean): string {
    return renderResultBody(result, expanded, theme, "Summary", hints).render(120).join("\n");
  }

  it("collapsed shows the summary and a line-count hint, not the content", () => {
    const text = body(okResult, false);
    expect(text).toContain("Summary");
    expect(text).toContain("3 lines,");
    expect(text).toContain("ctrl+o to expand");
    expect(text).not.toContain("line one");
  });

  it("uses singular for a single line", () => {
    const single = {
      content: [{ type: "text" as const, text: "only line" }],
      details: {},
    } as unknown as AgentToolResult;
    expect(body(single, false)).toContain("1 line,");
  });

  it("expanded shows the summary followed by the raw content", () => {
    const text = body(okResult, true);
    // render() pads each line to the width, so assert on line content and order
    expect(text.indexOf("Summary")).toBeLessThan(text.indexOf("line one"));
    expect(text).toContain("line one");
    expect(text).toContain("line two");
    expect(text).toContain("line three");
  });

  it("appends the dimmed suffix after the content when expanded", () => {
    const text = renderResultBody(okResult, true, theme, "Summary", hints, "Full output: /tmp/x.md")
      .render(120)
      .join("\n");
    expect(text.indexOf("line three")).toBeLessThan(text.indexOf("Full output: /tmp/x.md"));
  });
});
