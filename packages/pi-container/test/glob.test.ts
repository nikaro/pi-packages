import { describe, expect, it } from "vitest";
import { globToRegExp, matchesToolGlob, parseGrepOutputLine } from "../src/paths.ts";

describe("globToRegExp", () => {
  it("matches a literal path", () => {
    expect(globToRegExp("src/index.ts").test("src/index.ts")).toBe(true);
    expect(globToRegExp("src/index.ts").test("src/main.ts")).toBe(false);
  });

  it("keeps * within one segment", () => {
    const re = globToRegExp("*.ts");
    expect(re.test("index.ts")).toBe(true);
    expect(re.test("src/index.ts")).toBe(false);
  });

  it("spans zero or more segments with **/", () => {
    const re = globToRegExp("**/*.ts");
    expect(re.test("index.ts")).toBe(true);
    expect(re.test("src/index.ts")).toBe(true);
    expect(re.test("src/deep/index.ts")).toBe(true);
    expect(re.test("src/index.js")).toBe(false);
  });

  it("handles ** inside a pattern", () => {
    const re = globToRegExp("src/**/*.ts");
    expect(re.test("src/index.ts")).toBe(true);
    expect(re.test("src/a/b/index.ts")).toBe(true);
    expect(re.test("lib/index.ts")).toBe(false);
  });

  it("treats ? as one character", () => {
    expect(globToRegExp("file?.ts").test("file1.ts")).toBe(true);
    expect(globToRegExp("file?.ts").test("file12.ts")).toBe(false);
  });

  it("supports character classes", () => {
    expect(globToRegExp("test[0-9].ts").test("test3.ts")).toBe(true);
    expect(globToRegExp("test[!0-9].ts").test("test3.ts")).toBe(false);
    expect(globToRegExp("test[!0-9].ts").test("testa.ts")).toBe(true);
  });

  it("escapes regex metacharacters", () => {
    expect(globToRegExp("a.b+c.ts").test("a.b+c.ts")).toBe(true);
    expect(globToRegExp("a.b+c.ts").test("aXbXc.ts")).toBe(false);
  });

  it("matches dotfiles", () => {
    expect(globToRegExp("*.json").test(".eslintrc.json")).toBe(true);
  });
});

describe("matchesToolGlob", () => {
  it("matches basename patterns at any depth", () => {
    expect(matchesToolGlob("*.ts", "index.ts")).toBe(true);
    expect(matchesToolGlob("*.ts", "src/index.ts")).toBe(true);
    expect(matchesToolGlob("*.ts", "src/index.js")).toBe(false);
  });

  it("matches directory patterns", () => {
    expect(matchesToolGlob("src/**/*.ts", "src/index.ts")).toBe(true);
    expect(matchesToolGlob("src/**", "src/a/b.ts")).toBe(true);
  });

  it("applies the default ignore list", () => {
    expect(matchesToolGlob("**/node_modules/**", "node_modules/lib/index.js")).toBe(true);
    expect(matchesToolGlob("**/.git/**", ".git/config")).toBe(true);
  });

  it("ignores a leading ./ in the pattern", () => {
    expect(matchesToolGlob("./src/*.ts", "src/index.ts")).toBe(true);
    expect(matchesToolGlob("./src/**/*.ts", "src/a/b.ts")).toBe(true);
  });

  it("supports ! negation", () => {
    expect(matchesToolGlob("!./src/generated/*.ts", "src/generated/x.ts")).toBe(false);
    expect(matchesToolGlob("!*generated*", "src/generated/x.ts")).toBe(false);
    expect(matchesToolGlob("!*generated*", "src/handwritten/x.ts")).toBe(true);
  });
});

describe("parseGrepOutputLine", () => {
  it("parses match lines", () => {
    expect(parseGrepOutputLine("src/index.ts:12:const x = 1;")).toEqual({
      filePath: "src/index.ts",
      lineNumber: 12,
      text: "const x = 1;",
      isContext: false,
    });
  });

  it("parses context lines", () => {
    expect(parseGrepOutputLine("src/index.ts-13-let y = 2;")).toEqual({
      filePath: "src/index.ts",
      lineNumber: 13,
      text: "let y = 2;",
      isContext: true,
    });
  });

  it("keeps colons and digits in the text", () => {
    expect(parseGrepOutputLine("a.txt:1:see https://x.io:443/path")).toEqual({
      filePath: "a.txt",
      lineNumber: 1,
      text: "see https://x.io:443/path",
      isContext: false,
    });
  });

  it("returns null for non-grep lines", () => {
    expect(parseGrepOutputLine("--")).toBeNull();
    expect(parseGrepOutputLine("")).toBeNull();
  });

  it("parses an empty match text", () => {
    const parsed = parseGrepOutputLine("empty.txt:3:");
    expect(parsed).not.toBeNull();
    expect(parsed?.text).toBe("");
  });
});
