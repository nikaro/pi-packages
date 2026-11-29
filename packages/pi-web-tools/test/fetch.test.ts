import { describe, expect, it } from "vitest";
import { rewriteUrl, textToMarkdown } from "../fetch.ts";

describe("rewriteUrl", () => {
  it("rewrites GitHub blob to raw", () => {
    expect(rewriteUrl("https://github.com/owner/repo/blob/main/README.md")).toBe(
      "https://raw.githubusercontent.com/owner/repo/main/README.md",
    );
  });

  it("rewrites GitLab blob to raw", () => {
    expect(rewriteUrl("https://gitlab.example.com/group/project/-/blob/main/file.ts")).toBe(
      "https://gitlab.example.com/group/project/-/raw/main/file.ts",
    );
  });

  it("preserves query and hash when rewriting GitLab", () => {
    expect(rewriteUrl("https://gitlab.example.com/group/project/-/blob/main/file.ts?x=1#l10")).toBe(
      "https://gitlab.example.com/group/project/-/raw/main/file.ts?x=1#l10",
    );
  });

  it("preserves non-file URLs", () => {
    expect(rewriteUrl("https://example.com/page")).toBe("https://example.com/page");
  });
});

describe("textToMarkdown", () => {
  it("passes markdown through", () => {
    expect(textToMarkdown("text/markdown", "# Hello")).toBe("# Hello");
  });

  it("passes plain .md files through", () => {
    expect(textToMarkdown("text/plain", "# Hello", "https://example.com/readme.md")).toBe(
      "# Hello",
    );
  });

  it("wraps JSON in a fenced block", () => {
    expect(textToMarkdown("application/json", '{"a":1}')).toBe('```json\n{"a":1}\n```');
  });

  it("uses four backticks when body contains triple backticks", () => {
    expect(textToMarkdown("text/plain", "```")).toBe("````\n```\n````");
  });
});
