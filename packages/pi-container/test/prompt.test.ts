import { describe, expect, it } from "vitest";
import { containerPathGuidance, rewriteSystemPromptForContainer } from "../src/prompt.ts";

const HOST_CWD = "/Users/me/project";
const PACKAGE_DIR = "/Users/me/.pi/agent/packages/pi";

describe("containerPathGuidance", () => {
  it("scopes built-in tools to container paths and MCP/extension tools to host paths", () => {
    const guidance = containerPathGuidance(HOST_CWD, PACKAGE_DIR);
    expect(guidance).toContain("Current working directory: /workspace");
    expect(guidance).toContain(
      "- Built-in tools (bash, read, write, edit, ls, find, grep) run inside the container: use container paths",
    );
    expect(guidance).toContain("/workspace for the project (read-write)");
    expect(guidance).toContain("/pi/package for pi's README, docs/, and examples/ (read-only)");
    expect(guidance).toContain("- MCP tools and other extensions' tools run on the host:");
    expect(guidance).toContain(`${HOST_CWD} for the project; container paths like /workspace`);
  });

  it("maps the two views for paths that cross the boundary", () => {
    const guidance = containerPathGuidance(HOST_CWD, PACKAGE_DIR);
    expect(guidance).toContain(`/workspace/<path> is ${HOST_CWD}/<path> on the host`);
    expect(guidance).toContain(`/pi/package/<path> is ${PACKAGE_DIR}/<path>`);
  });

  it("omits the package mount when the package dir is unknown", () => {
    const guidance = containerPathGuidance(HOST_CWD);
    expect(guidance).not.toContain("/pi/package");
    expect(guidance).not.toContain(PACKAGE_DIR);
  });
});

describe("rewriteSystemPromptForContainer", () => {
  it("replaces the host cwd line with the path guidance", () => {
    const prompt = `Intro\n\nCurrent working directory: ${HOST_CWD}\n\nMore text`;
    const out = rewriteSystemPromptForContainer(prompt, HOST_CWD, PACKAGE_DIR);
    expect(out).not.toContain(`Current working directory: ${HOST_CWD}`);
    expect(out).toContain("Current working directory: /workspace");
    expect(out).toContain("More text");
  });

  it("appends the guidance when the prompt has no cwd line", () => {
    const out = rewriteSystemPromptForContainer("Prompt without cwd line", HOST_CWD);
    expect(out).toContain("Prompt without cwd line");
    expect(out).toContain("Current working directory: /workspace");
    expect(out).toContain(`${HOST_CWD} for the project`);
  });

  it("rewrites pi package doc paths to the read-only package mount", () => {
    const prompt = [
      "Docs: /opt/pi/package/README.md and /opt/pi/package/docs/extensions.md",
      "Examples: /opt/pi/package/examples",
      "Unrelated: /opt/pi/package/other",
    ].join("\n");
    const out = rewriteSystemPromptForContainer(prompt, HOST_CWD, "/opt/pi/package");
    expect(out).toContain("Docs: /pi/package/README.md and /pi/package/docs/extensions.md");
    expect(out).toContain("Examples: /pi/package/examples");
    expect(out).toContain("Unrelated: /opt/pi/package/other");
    expect(out).not.toContain("/opt/pi/package/README.md");
  });

  it("leaves doc paths alone when no package dir is known", () => {
    const out = rewriteSystemPromptForContainer("docs: /opt/pi/package/docs", "/p");
    expect(out).toContain("/opt/pi/package/docs");
  });

  it("keeps $ sequences in host paths literal when replacing", () => {
    const cwd = "/Users/me/a$&b";
    const out = rewriteSystemPromptForContainer(`Current working directory: ${cwd}`, cwd);
    expect(out).toContain(`/workspace/<path> is ${cwd}/<path>`);
  });
});
