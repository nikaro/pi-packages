import { createHash } from "node:crypto";
import path from "node:path";
import { existsSync } from "node:fs";
import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import type { Skill } from "@earendil-works/pi-coding-agent";
import { GUEST_PACKAGE, GUEST_SKILLS, isInsideHostPath, safeRealpath, toPosix } from "./paths.ts";

/** Everything needed to place one skill in the guest. */
export type SkillMountInput = Pick<Skill, "filePath" | "baseDir">;

/**
 * Guest-side skill mount state for one container: which host root directories
 * (resolved through symlinks) are mounted where under /pi/skills, and the
 * advertised SKILL.md path -> guest path rewrites for the system prompt.
 */
export interface SkillMountState {
  /** Mounted host root (realpath) -> guest dir under /pi/skills. */
  mountedRoots: Map<string, string>;
  /** Advertised host SKILL.md path -> guest SKILL.md path. */
  guestFilePaths: Map<string, string>;
}

export function emptySkillMountState(): SkillMountState {
  return { mountedRoots: new Map(), guestFilePaths: new Map() };
}

/**
 * Guest mount name for one skill root: the directory basename, lowercased to
 * the Agent Skills charset, falling back to a hash. A collision with a
 * different root gets a deterministic suffix from the real path.
 */
function skillRootMountName(rootDir: string, usedNames: Set<string>): string {
  const sanitize = (value: string): string =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const base = sanitize(path.basename(rootDir));
  if (base && !usedNames.has(base)) return base;
  const hash = createHash("sha256").update(rootDir).digest("hex").slice(0, 8);
  return `${base || "skills"}-${hash}`;
}

/**
 * Grow the mount state from pi's loaded skills. A skill that resolves (after
 * chasing symlinks on the host) inside the workspace or the pi package is
 * already covered by those mounts — only a guest-path rewrite is recorded.
 * Anything else mounts its skill root directory — the skill's parent — once,
 * read-only, at /pi/skills/<root-name>: the VMM caps virtiofs shares, so a
 * mount per skill breaks the boot at real skill counts. Returns whether new
 * roots were added and the container must be recreated to carry them.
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
    let root = path.dirname(real);
    if (path.dirname(root) === root) root = real;
    let guestRoot = state.mountedRoots.get(root);
    if (!guestRoot) {
      const name = skillRootMountName(root, usedNames);
      guestRoot = path.posix.join(GUEST_SKILLS, name);
      state.mountedRoots.set(root, guestRoot);
      usedNames.add(name);
      grew = true;
    }
    state.guestFilePaths.set(
      skill.filePath,
      path.posix.join(guestRoot, path.basename(real), "SKILL.md"),
    );
  }
  return grew;
}

/** Runtime `-v` args for the mounted skill roots: real host dir, read-only. */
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
    found.push(...skills.map(({ filePath, baseDir }) => ({ filePath, baseDir })));
  }
  return found;
}
