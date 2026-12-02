import { accessSync, constants, existsSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

export function commandExists(
  command: string,
  cwd = process.cwd(),
  pathValue = process.env.PATH ?? "",
) {
  return resolveCommandPath(command, cwd, pathValue) !== undefined;
}

export function commandPathValue(env?: Record<string, string>) {
  return env?.PATH ?? process.env.PATH ?? "";
}

export function mergeEnvironment(overrides: Record<string, string> | undefined) {
  return { ...process.env, ...overrides };
}

export function resolveCommandPath(
  command: string,
  cwd = process.cwd(),
  pathValue = process.env.PATH ?? "",
) {
  if (command.includes("/")) {
    const commandPath = path.isAbsolute(command) ? command : path.resolve(cwd, command);
    return isRunnableFile(commandPath) ? commandPath : undefined;
  }

  for (const directory of pathValue.split(":")) {
    const candidate = path.resolve(cwd, directory || ".", command);
    if (isRunnableFile(candidate)) return candidate;
  }

  return undefined;
}

function isRunnableFile(filePath: string) {
  if (!existsSync(filePath)) return false;
  try {
    if (!statSync(filePath).isFile()) return false;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
