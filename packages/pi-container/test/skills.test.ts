import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rewriteSystemPromptForContainer } from "../src/prompt.ts";
import {
  emptySkillMountState,
  mergeSkillMounts,
  scanSkillDirs,
  skillVolumeArgs,
  type SkillMountState,
} from "../src/skills.ts";

let root: string;
let workspace: string;
let packageDir: string;

beforeEach(() => {
  // Realpath the temp root: on macOS /var/folders/... resolves to
  // /private/var/folders/..., and every expected path must share one spelling.
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "pi-container-skills-")));
  workspace = path.join(root, "project");
  packageDir = path.join(root, "agent", "packages", "pi");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(packageDir, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeSkill(dir: string, name: string, description = "Does things"): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\n\nBody.\n`,
  );
  return path.join(dir, "SKILL.md");
}

function skillInput(baseDir: string, name: string) {
  const filePath = path.join(baseDir, "SKILL.md");
  return { name, filePath, baseDir };
}

describe("mergeSkillMounts", () => {
  it("mounts a skill's root directory once, read-only, under /pi/skills", () => {
    const skillDir = path.join(root, "user-skills", "reviewer");
    writeSkill(skillDir, "reviewer");
    const skill = skillInput(skillDir, "reviewer");
    const state = emptySkillMountState();
    expect(mergeSkillMounts(state, [skill], workspace, packageDir)).toBe(true);

    expect(skillVolumeArgs(state)).toEqual([
      `${path.join(root, "user-skills")}:/pi/skills/user-skills:ro`,
    ]);
    expect(state.guestFilePaths.get(skill.filePath)).toBe(
      "/pi/skills/user-skills/reviewer/SKILL.md",
    );
  });

  it("mounts a second skill in the same root without growing", () => {
    const skillsRoot = path.join(root, "user-skills");
    const reviewerDir = path.join(skillsRoot, "reviewer");
    const linterDir = path.join(skillsRoot, "linter");
    writeSkill(reviewerDir, "reviewer");
    writeSkill(linterDir, "linter");
    const reviewer = skillInput(reviewerDir, "reviewer");
    const linter = skillInput(linterDir, "linter");
    const state = emptySkillMountState();
    mergeSkillMounts(state, [reviewer], workspace, packageDir);
    const before = skillVolumeArgs(state);

    expect(mergeSkillMounts(state, [linter], workspace, packageDir)).toBe(false);
    expect(skillVolumeArgs(state)).toEqual(before);
    expect(state.guestFilePaths.get(linter.filePath)).toBe(
      "/pi/skills/user-skills/linter/SKILL.md",
    );
  });

  it("resolves symlinked skill directories to the real root before mounting", () => {
    const realDir = path.join(root, "repos", "skills", "linked");
    writeSkill(realDir, "linked");
    const skillsRoot = path.join(root, "user-skills");
    mkdirSync(skillsRoot, { recursive: true });
    symlinkSync(realDir, path.join(skillsRoot, "linked"), "dir");

    const state = emptySkillMountState();
    const advertised = path.join(skillsRoot, "linked");
    mergeSkillMounts(state, [skillInput(advertised, "linked")], workspace, packageDir);

    expect(skillVolumeArgs(state)).toEqual([
      `${path.join(root, "repos", "skills")}:/pi/skills/skills:ro`,
    ]);
    expect(state.guestFilePaths.get(path.join(advertised, "SKILL.md"))).toBe(
      "/pi/skills/skills/linked/SKILL.md",
    );
  });

  it("maps workspace skills to the same path without mounting", () => {
    const projectSkillDir = path.join(workspace, ".pi", "skills", "project-skill");
    writeSkill(projectSkillDir, "project-skill");
    const state = emptySkillMountState();
    const advertised = path.join(realpathSync(workspace), ".pi", "skills", "project-skill");

    expect(
      mergeSkillMounts(state, [skillInput(advertised, "project-skill")], workspace, packageDir),
    ).toBe(false);
    expect(skillVolumeArgs(state)).toEqual([]);
    const advertisedPath = path.join(advertised, "SKILL.md");
    expect(state.guestFilePaths.get(advertisedPath)).toBe(
      advertisedPath.split(path.sep).join(path.posix.sep),
    );
  });

  it("maps package skills to the /pi/package view without mounting", () => {
    const packageSkillDir = path.join(packageDir, "skills", "bundled");
    writeSkill(packageSkillDir, "bundled");
    const state = emptySkillMountState();
    const advertised = path.join(realpathSync(packageDir), "skills", "bundled");

    mergeSkillMounts(state, [skillInput(advertised, "bundled")], workspace, packageDir);
    expect(skillVolumeArgs(state)).toEqual([]);
    expect(state.guestFilePaths.get(path.join(advertised, "SKILL.md"))).toBe(
      "/pi/package/skills/bundled/SKILL.md",
    );
  });

  it("skips skills whose directory cannot be resolved", () => {
    const state = emptySkillMountState();
    const gone = skillInput(path.join(root, "does-not-exist", "gone"), "gone");
    expect(mergeSkillMounts(state, [gone], workspace, packageDir)).toBe(false);
    expect(state.guestFilePaths.has(gone.filePath)).toBe(false);
    expect(skillVolumeArgs(state)).toEqual([]);
  });

  it("gives colliding root names a deterministic suffix from the real path", () => {
    const firstRoot = path.join(root, "one", "skills");
    const secondRoot = path.join(root, "two", "skills");
    writeSkill(path.join(firstRoot, "a"), "a");
    writeSkill(path.join(secondRoot, "b"), "b");
    const first = skillInput(path.join(firstRoot, "a"), "a");
    const second = skillInput(path.join(secondRoot, "b"), "b");
    const state: SkillMountState = emptySkillMountState();
    mergeSkillMounts(state, [first], workspace, packageDir);
    const args = skillVolumeArgs(state);
    mergeSkillMounts(state, [second], workspace, packageDir);
    const grown = skillVolumeArgs(state);

    expect(grown).toHaveLength(2);
    expect(args).toEqual([args[0]]);
    expect(grown[1]).toMatch(/\/pi\/skills\/skills-[0-9a-f]{8}:ro$/);
  });

  it("does not grow when merging already mounted roots", () => {
    const skillDir = path.join(root, "user-skills", "reviewer");
    writeSkill(skillDir, "reviewer");
    const skill = skillInput(skillDir, "reviewer");
    const state = emptySkillMountState();
    mergeSkillMounts(state, [skill], workspace, packageDir);
    const before = skillVolumeArgs(state);

    expect(mergeSkillMounts(state, [skill], workspace, packageDir)).toBe(false);
    expect(skillVolumeArgs(state)).toEqual(before);
  });
});

describe("skill root name charset handling", () => {
  it("sanitizes root basenames and falls back to a hash for empty ones", () => {
    const messyRoot = path.join(root, "My Skills!");
    writeSkill(path.join(messyRoot, "a"), "a");
    const messy = skillInput(path.join(messyRoot, "a"), "a");
    const state = emptySkillMountState();
    mergeSkillMounts(state, [messy], workspace, packageDir);

    expect([...state.mountedRoots.values()]).toEqual(["/pi/skills/my-skills"]);
  });
});

describe("scanSkillDirs", () => {
  it("loads skills with pi's rules and ignores missing dirs", () => {
    const root1 = path.join(root, "agents-skills");
    writeSkill(path.join(root1, "alpha"), "alpha");
    const realDir = path.join(root, "elsewhere", "beta");
    writeSkill(realDir, "beta");
    mkdirSync(path.join(root1, "gamma"), { recursive: true });
    symlinkSync(realDir, path.join(root1, "beta"), "dir");

    const found = scanSkillDirs([path.join(root, "nope"), root1]);
    expect(found).toHaveLength(2);
    const beta = found.find((s) => s.baseDir === path.join(root1, "beta"));
    expect(beta).toBeDefined();
    expect(realpathSync(beta?.baseDir ?? "")).toBe(realDir);
  });
});

describe("prompt rewriting for skills", () => {
  it("rewrites advertised skill locations to their guest paths", () => {
    const skillDir = path.join(root, "user-skills", "reviewer");
    writeSkill(skillDir, "reviewer");
    const skill = skillInput(skillDir, "reviewer");
    const state = emptySkillMountState();
    mergeSkillMounts(state, [skill], workspace, packageDir);

    const prompt = [
      "Use the read tool to load a skill's file when the task matches its description.",
      "<available_skills>",
      "  <skill>",
      `    <name>reviewer</name>`,
      `    <location>${skill.filePath}</location>`,
      "  </skill>",
      "</available_skills>",
    ].join("\n");
    const out = rewriteSystemPromptForContainer(
      prompt,
      workspace,
      packageDir,
      state.guestFilePaths,
    );
    expect(out).toContain("<location>/pi/skills/user-skills/reviewer/SKILL.md</location>");
    expect(out).not.toContain(skill.filePath);
    expect(out).toContain("/pi/skills for loaded skills (read-only)");
  });

  it("leaves prompts alone without skill state and omits the skills scope", () => {
    const out = rewriteSystemPromptForContainer("no skills here", "/tmp/project");
    expect(out).toContain("no skills here");
    expect(out).not.toContain("/pi/skills");
  });
});
