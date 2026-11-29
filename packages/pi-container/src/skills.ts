import { createHash } from "node:crypto";
import path from "node:path";
import { existsSync } from "node:fs";
import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import type { Skill } from "@earendil-works/pi-coding-agent";
import { GUEST_PACKAGE, GUEST_SKILLS, isInsideHostPath, safeRealpath, toPosix } from "./paths.ts";

/** Everything needed to mount one loaded skill. */
export type SkillMountInput = Pick<Skill, "name" | "filePath" | "baseDir">;

/**
 * Guest-side skill mount state for one container: which host directories
 * (resolved through symlinks) are mounted where under /pi/skills, and the
 * advertised SKILL.md path -> guest path rewrites for the system prompt.
 */
export interface SkillMountState {
  /** Mounted host directory (realpath) -> guest dir under /pi/skills. */
  mountedRoots: Map<string, string>;
  /** Advertised host SKILL.md path -> guest SKILL.md path. */
  guestFilePaths: Map<string, string>;
}

export function emptySkillMountState(): SkillMountState {
  return { mountedRoots: new Map(), guestFilePaths: new Map() };
}

/**
 * Guest mount name for a skill: the frontmatter name, lowercased to the Agent
 * Skills charset, falling back to the directory name. A collision with a
 * different directory gets a deterministic suffix from the real path.
 */
function skillMountName(name: string, rootDir: string, usedNames: Set<string>): string {
  const sanitize = (value: string): string =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const base = sanitize(name) || sanitize(path.basename(rootDir)) || "skill";
  if (!usedNames.has(base)) return base;
  const hash = createHash("sha256").update(rootDir).digest("hex").slice(0, 8);
  return `${base}-${hash}`;
}

/**
 * Grow the mount state from pi's loaded skills. A skill that resolves (after
 * chasing symlinks on the host) inside the workspace or the pi package is
 * already covered by those mounts — only a guest-path rewrite is recorded.
 * Anything else mounts its real directory read-only at /pi/skills/<name>,
 * deduplicated by real path. Returns whether new roots were added and the
 * container must be recreated to carry them.
 */
export function mergeSkillMounts(
  state: SkillMountState,
  skills: ReadonlyArray<SkillMountInput>,
  workspaceDir: string,
  packageDir?: string,
): boolean {
  const workspaceReal = safeRealpath(workspaceDir);
  const packageReal = packageDir ? safeRealpath(packageDir) : undefined;
  const usedNames = new Set<string>();
  for (const guestDir of state.mountedRoots.values()) {
    usedNames.add(path.posix.basename(guestDir));
  }
  let grew = false;
  for (const skill of skills) {
    const real = safeRealpath(skill.baseDir);
    if (!real) continue;
    if (workspaceReal && isInsideHostPath(workspaceReal, real)) {
      state.guestFilePaths.set(
        skill.filePath,
        path.posix.join(
          toPosix(workspaceDir),
          toPosix(path.relative(workspaceReal, real)),
          "SKILL.md",
        ),
      );
      continue;
    }
    if (packageReal && isInsideHostPath(packageReal, real)) {
      state.guestFilePaths.set(
        skill.filePath,
        path.posix.join(GUEST_PACKAGE, toPosix(path.relative(packageReal, real)), "SKILL.md"),
      );
      continue;
    }
    let guestDir = state.mountedRoots.get(real);
    if (!guestDir) {
      const name = skillMountName(skill.name, real, usedNames);
      guestDir = path.posix.join(GUEST_SKILLS, name);
      state.mountedRoots.set(real, guestDir);
      usedNames.add(name);
      grew = true;
    }
    state.guestFilePaths.set(skill.filePath, path.posix.join(guestDir, "SKILL.md"));
  }
  return grew;
}

/** Runtime `-v` args for the mounted skill dirs: real host dir, read-only. */
export function skillVolumeArgs(state: SkillMountState): string[] {
  return [...state.mountedRoots].map(([realDir, guestDir]) => `${realDir}:${guestDir}:ro`);
}

/**
 * Skills under the given pi skill locations, loaded with pi's own discovery
 * rules. Used before the first prompt, when pi's authoritative skill list is
 * not yet available, so the eager boot already carries the common set.
 */
export function scanSkillDirs(dirs: ReadonlyArray<string>): SkillMountInput[] {
  const found: SkillMountInput[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const { skills } = loadSkillsFromDir({ dir, source: "pi-container" });
    found.push(
      ...skills.map(({ name, filePath, baseDir }) => ({
        name,
        filePath,
        baseDir,
      })),
    );
  }
  return found;
}
