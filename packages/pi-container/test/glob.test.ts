import { describe, expect, it } from "vitest";
import { compileToolGlob, globToRegExp } from "../src/paths.ts";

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

describe("compileToolGlob", () => {
  it("matches name patterns without / at any depth", () => {
    expect(compileToolGlob("*.ts")("index.ts")).toBe(true);
    expect(compileToolGlob("*.ts")("src/index.ts")).toBe(true);
    expect(compileToolGlob("*.ts")("src/index.js")).toBe(false);
  });

  it("anchors slash-containing patterns to the search root, like fd --full-path and rg --glob", () => {
    expect(compileToolGlob("src/*.ts")("src/index.ts")).toBe(true);
    expect(compileToolGlob("src/*.ts")("pkg/src/index.ts")).toBe(false);
    expect(compileToolGlob("**/src/*.ts")("pkg/src/index.ts")).toBe(true);
  });

  it("matches directory patterns", () => {
    expect(compileToolGlob("src/**/*.ts")("src/index.ts")).toBe(true);
    expect(compileToolGlob("src/**")("src/a/b.ts")).toBe(true);
  });

  it("applies the default ignore list", () => {
    expect(compileToolGlob("**/node_modules/**")("node_modules/lib/index.js")).toBe(true);
    expect(compileToolGlob("**/.git/**")(".git/config")).toBe(true);
  });

  it("ignores a leading ./ in the pattern", () => {
    expect(compileToolGlob("./src/*.ts")("src/index.ts")).toBe(true);
    expect(compileToolGlob("././src/**/*.ts")("src/a/b.ts")).toBe(true);
  });

  it("supports ! negation in the ripgrep dialect only", () => {
    expect(compileToolGlob("!./src/generated/*.ts", true)("src/generated/x.ts")).toBe(false);
    expect(compileToolGlob("!*generated*", true)("src/generated/x.ts")).toBe(false);
    expect(compileToolGlob("!*generated*", true)("src/handwritten/x.ts")).toBe(true);
    // fd has no negated patterns: "!" stays a literal character.
    expect(compileToolGlob("!*generated*")("src/generated/x.ts")).toBe(false);
  });
});
