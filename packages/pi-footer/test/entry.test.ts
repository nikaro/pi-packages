import { describe, expect, it } from "vitest";
import { visibleWidth } from "@earendil-works/pi-tui";
import registerFooter from "../index.ts";
import { stripSgr } from "./helpers.ts";

interface FooterComponent {
  render(width: number): string[];
  dispose(): void;
  invalidate(): void;
}

// Drive the real session_start -> setFooter -> render pipeline with stand-ins
// for pi's extension API. Git and usage sources degrade to empty values here,
// so the assertions check the render pipeline's structure, not live data.
function buildFooter(): FooterComponent {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => void>();
  registerFooter({
    on: (event: string, handler: (event: unknown, ctx: unknown) => void) =>
      handlers.set(event, handler),
    getThinkingLevel: () => "off",
  } as never);
  const sessionStart = handlers.get("session_start");
  if (!sessionStart) throw new Error("registerFooter did not handle session_start");

  let factory: ((tui: unknown, theme: unknown, footerData: unknown) => FooterComponent) | undefined;
  sessionStart(
    {},
    {
      model: { name: "test-model", contextWindow: 100_000 },
      sessionManager: { getEntries: () => [] },
      getContextUsage: () => undefined,
      ui: { setFooter: (f: typeof factory) => (factory = f) },
    },
  );
  if (!factory) throw new Error("setFooter was not called");

  return factory(
    { requestRender() {} },
    { fg: (_token: string, text: string) => text },
    {
      onBranchChange: () => () => {},
      getGitBranch: () => "main",
      getExtensionStatuses: () => new Map(),
    },
  );
}

describe("footer entry", () => {
  it("renders lines that fit the terminal width", () => {
    const footer = buildFooter();
    for (const width of [200, 120, 80, 40]) {
      const lines = footer.render(width);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
  });

  it("shows the model, directory, and branch", () => {
    const footer = buildFooter();
    const text = stripSgr(footer.render(200).join("\n"));
    expect(text).toContain("test-model");
    expect(text).toContain("pi-footer");
    expect(text).toContain("main");
  });

  it("dispose and invalidate are safe to call", () => {
    const footer = buildFooter();
    expect(() => footer.dispose()).not.toThrow();
    expect(() => footer.invalidate()).not.toThrow();
  });
});
