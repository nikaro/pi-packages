import path from "node:path";
import { GUEST_PACKAGE, GUEST_SKILLS, toPosix } from "./paths.ts";

/**
 * The prompt block that states the container's path scope. Built-in tools run
 * inside the container and only see its mounts; MCP servers and other
 * extensions' tools run on the host and only see host paths. Project paths are
 * identical in both places (the working directory is mounted at the same
 * absolute path), so the only translated paths are /pi/package and /pi/skills.
 * The package scope line only appears when the package dir is known.
 */
export function containerPathGuidance(
  localCwd: string,
  packageDir?: string,
  skillsMount?: boolean,
): string {
  const cwd = toPosix(localCwd);
  const packageScope = packageDir
    ? `, ${GUEST_PACKAGE} for pi's README, docs/, and examples/ (read-only)`
    : "";
  const skillsScope = skillsMount ? `, ${GUEST_SKILLS} for loaded skills (read-only)` : "";
  const packageMap = packageDir ? `; ${GUEST_PACKAGE}/<path> is ${packageDir}/<path>` : "";
  const containerOnlyPaths =
    packageDir && skillsMount
      ? `${GUEST_PACKAGE} and ${GUEST_SKILLS}`
      : packageDir
        ? GUEST_PACKAGE
        : skillsMount
          ? GUEST_SKILLS
          : "";
  const boundaryLine = containerOnlyPaths
    ? `The working directory is bind-mounted at the same path in the container, so project paths are identical in both places. Only paths under ${containerOnlyPaths} exist only inside the container and must be translated when crossing the boundary${packageMap}.`
    : `The working directory is bind-mounted at the same path in the container, so project paths are identical in both places.`;
  return [
    `Current working directory: ${cwd}`,
    "",
    "Tools run in two places and see only their own filesystem — match the path spelling to where the tool runs:",
    `- Built-in tools (bash, read, write, edit, ls, find, grep) run inside the container: use container paths — ${cwd} for the project (read-write)${packageScope}${skillsScope}.`,
    `- MCP tools and other extensions' tools run on the host: use host paths — ${localCwd} for the project.`,
    boundaryLine,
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
