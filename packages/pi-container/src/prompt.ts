import path from "node:path";
import { GUEST_PACKAGE, GUEST_SKILLS, GUEST_WORKSPACE } from "./paths.ts";

/**
 * The prompt block that states the container's path scope. Built-in tools are
 * re-registered against the container and only see its mounts, while MCP
 * servers and other extensions' tools run outside it and only see host paths —
 * the same file has two spellings, and passing the wrong one is the common
 * failure. The package mount line only applies when the package dir is known.
 */
export function containerPathGuidance(
  localCwd: string,
  packageDir?: string,
  skillsMount?: boolean,
): string {
  const packageScope = packageDir
    ? `, ${GUEST_PACKAGE} for pi's README, docs/, and examples/ (read-only)`
    : "";
  const skillsScope = skillsMount ? `, ${GUEST_SKILLS} for loaded skills (read-only)` : "";
  const packageMap = packageDir ? `; ${GUEST_PACKAGE}/<path> is ${packageDir}/<path>` : "";
  return [
    `Current working directory: ${GUEST_WORKSPACE}`,
    "",
    "Tools run in two places and see only their own filesystem — match the path spelling to where the tool runs:",
    `- Built-in tools (bash, read, write, edit, ls, find, grep) run inside the container: use container paths — ${GUEST_WORKSPACE} for the project (read-write)${packageScope}${skillsScope}.`,
    `- MCP tools and other extensions' tools run on the host: use host paths — ${localCwd} for the project; container paths like ${GUEST_WORKSPACE} do not exist for them.`,
    `- Translate when a path crosses the boundary: ${GUEST_WORKSPACE}/<path> is ${localCwd}/<path> on the host${packageMap}.`,
  ].join("\n");
}

/**
 * Rewrite the system prompt for the container view: advertised skill file
 * paths become their mounted guest paths, the pi package's documentation
 * paths (README, docs/, examples/) become /pi/package/..., and the cwd line
 * carries the path-scope guidance so container paths and host paths are used
 * with the tools that can see them.
 */
export function rewriteSystemPromptForContainer(
  systemPrompt: string,
  localCwd: string,
  packageDir?: string,
  skillGuestFilePaths?: ReadonlyMap<string, string>,
): string {
  let rewritten = systemPrompt;
  if (skillGuestFilePaths) {
    for (const [hostPath, guestPath] of skillGuestFilePaths) {
      rewritten = rewritten.split(hostPath).join(guestPath);
    }
  }
  if (packageDir) {
    const map: Record<string, string> = {
      [path.join(packageDir, "README.md")]: path.posix.join(GUEST_PACKAGE, "README.md"),
      [path.join(packageDir, "docs")]: path.posix.join(GUEST_PACKAGE, "docs"),
      [path.join(packageDir, "examples")]: path.posix.join(GUEST_PACKAGE, "examples"),
    };
    for (const [hostPath, guestPath] of Object.entries(map)) {
      rewritten = rewritten.split(hostPath).join(guestPath);
    }
  }
  const hostLine = `Current working directory: ${localCwd}`;
  const skillsMount =
    skillGuestFilePaths !== undefined &&
    [...skillGuestFilePaths.values()].some((guestPath) => guestPath.startsWith(`${GUEST_SKILLS}/`));
  const guidance = containerPathGuidance(localCwd, packageDir, skillsMount);
  return rewritten.includes(hostLine)
    ? rewritten.replace(hostLine, () => guidance)
    : `${rewritten}\n\n${guidance}`;
}
