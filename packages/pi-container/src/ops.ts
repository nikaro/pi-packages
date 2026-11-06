import path from "node:path";
import type {
  BashOperations,
  EditOperations,
  FindOperations,
  GrepToolInput,
  LsOperations,
  ReadOperations,
  WriteOperations,
} from "@earendil-works/pi-coding-agent";
import { containerEnvArgs } from "./env.ts";
import {
  GUEST_WORKSPACE,
  globToRegExp,
  matchesToolGlob,
  parseGrepOutputLine,
  toGuestPath,
} from "./paths.ts";
import type { CommandResult } from "./runtime.ts";
import { ContainerSandbox, isStaleContainerError } from "./runtime.ts";

function requireSuccess(result: CommandResult, fallback: string): void {
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || `${fallback} (exit ${result.exitCode ?? "null"})`);
  }
}

/**
 * Binary-safe read through the container: base64 on the wire, decoded here.
 * base64 output includes line breaks; the decoder skips them.
 */
async function readFileFromContainer(
  sandbox: ContainerSandbox,
  absolutePath: string,
): Promise<Buffer> {
  const result = await sandbox.execWithRestart(["exec", sandbox.name, "base64", absolutePath]);
  requireSuccess(result, `unable to read ${absolutePath}`);
  return Buffer.from(result.stdout, "base64");
}

export function createContainerReadOps(sandbox: ContainerSandbox): ReadOperations {
  return {
    readFile: (absolutePath) => readFileFromContainer(sandbox, absolutePath),
    access: async (absolutePath) => {
      const result = await sandbox.execWithRestart([
        "exec",
        sandbox.name,
        "test",
        "-r",
        absolutePath,
      ]);
      requireSuccess(result, `not readable: ${absolutePath}`);
    },
    detectImageMimeType: async (absolutePath) => {
      const ext = path.posix.extname(absolutePath).toLowerCase();
      return (
        {
          ".png": "image/png",
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
          ".gif": "image/gif",
          ".webp": "image/webp",
        }[ext] ?? null
      );
    },
  };
}

/**
 * Write file contents through the container as chunked base64 argv: every
 * chunk is one exec appending to the file, so content size is unbounded and
 * each call stays far below every runtime's argv limit (chunks are kept
 * 4-character aligned so each decodes independently). A stale container
 * mid-write restarts and redoes the whole write from scratch.
 */
export function splitBase64Chunks(value: string, size: number): string[] {
  const chunks: string[] = [];
  for (let offset = 0; offset < value.length; offset += size) {
    chunks.push(value.slice(offset, offset + size));
  }
  return chunks.length > 0 ? chunks : [""];
}

const WRITE_CHUNK_CHARS = 24_000; // divisible by 4; ~18KB of content per exec

async function writeFileChunks(
  sandbox: ContainerSandbox,
  absolutePath: string,
  base64: string,
): Promise<void> {
  const chunks = splitBase64Chunks(base64, WRITE_CHUNK_CHARS);
  for (let index = 0; index < chunks.length; index++) {
    const redirect = index === 0 ? ">" : ">>";
    const result = await sandbox.exec([
      "exec",
      sandbox.name,
      "sh",
      "-c",
      `printf %s "$1" | base64 -d ${redirect} "$2"`,
      "sh",
      chunks[index],
      absolutePath,
    ]);
    requireSuccess(result, `unable to write ${absolutePath}`);
  }
}

async function writeFileThroughContainer(
  sandbox: ContainerSandbox,
  absolutePath: string,
  content: string,
): Promise<void> {
  const base64 = Buffer.from(content, "utf8").toString("base64");
  try {
    await writeFileChunks(sandbox, absolutePath, base64);
  } catch (error) {
    const stderr = error instanceof Error ? error.message : String(error);
    if (!isStaleContainerError(sandbox.runtime, stderr)) throw error;
    await sandbox.restart();
    await writeFileChunks(sandbox, absolutePath, base64);
  }
}

export function createContainerWriteOps(sandbox: ContainerSandbox): WriteOperations {
  return {
    writeFile: (absolutePath, content) => writeFileThroughContainer(sandbox, absolutePath, content),
    mkdir: async (dirPath) => {
      const result = await sandbox.execWithRestart(["exec", sandbox.name, "mkdir", "-p", dirPath]);
      requireSuccess(result, `unable to create directory ${dirPath}`);
    },
  };
}

export function createContainerEditOps(sandbox: ContainerSandbox): EditOperations {
  const read = createContainerReadOps(sandbox);
  const write = createContainerWriteOps(sandbox);
  return {
    readFile: read.readFile,
    writeFile: write.writeFile,
    access: async (absolutePath) => {
      const result = await sandbox.execWithRestart([
        "exec",
        sandbox.name,
        "sh",
        "-c",
        'test -r "$1" && test -w "$1"',
        "sh",
        absolutePath,
      ]);
      requireSuccess(result, `not writable: ${absolutePath}`);
    },
  };
}

export function createContainerLsOps(sandbox: ContainerSandbox): LsOperations {
  /** One exec for kind+existence: `d`irectory, `f`ile, or `n`o such entry. */
  const probe = async (absolutePath: string): Promise<"d" | "f" | "n"> => {
    const result = await sandbox.execWithRestart([
      "exec",
      sandbox.name,
      "sh",
      "-c",
      'if [ -d "$1" ]; then printf d; elif [ -e "$1" ]; then printf f; else printf n; fi',
      "sh",
      absolutePath,
    ]);
    requireSuccess(result, `unable to stat ${absolutePath}`);
    const kind = result.stdout.trim();
    if (kind === "d" || kind === "f") return kind;
    throw new Error(`no such file or directory: ${absolutePath}`);
  };
  return {
    exists: async (absolutePath) => {
      const result = await sandbox.execWithRestart([
        "exec",
        sandbox.name,
        "test",
        "-e",
        absolutePath,
      ]);
      return result.exitCode === 0;
    },
    stat: async (absolutePath) => {
      const kind = await probe(absolutePath);
      return { isDirectory: () => kind === "d" };
    },
    readdir: async (absolutePath) => {
      const result = await sandbox.execWithRestart([
        "exec",
        sandbox.name,
        "ls",
        "-1A",
        absolutePath,
      ]);
      requireSuccess(result, `unable to list ${absolutePath}`);
      return result.stdout.split("\n").filter((entry) => entry.length > 0);
    },
  };
}

/**
 * Find operations backed by the container's `find` plus in-process glob
 * matching. NOTE: node_modules/.git are pruned at the find level for
 * performance, mirroring pi's default ignore list (which filters them from
 * results anyway); a model explicitly globbing into them gets no results.
 */
export function createContainerFindOps(sandbox: ContainerSandbox): FindOperations {
  return {
    exists: async (absolutePath) => {
      const result = await sandbox.execWithRestart([
        "exec",
        sandbox.name,
        "test",
        "-e",
        absolutePath,
      ]);
      return result.exitCode === 0;
    },
    glob: async (pattern, cwd, { ignore, limit }) => {
      const root = path.posix.resolve(cwd);
      const found = await sandbox.execWithRestart([
        "exec",
        sandbox.name,
        "find",
        root,
        "(",
        "-name",
        "node_modules",
        "-o",
        "-name",
        ".git",
        ")",
        "-prune",
        "-o",
        "-type",
        "f",
        "-print",
      ]);
      requireSuccess(found, `unable to search ${root}`);
      const patternRe = globToRegExp(pattern);
      const anyDepthRe = relativePathIncludesSlash(pattern) ? globToRegExp(`**/${pattern}`) : null;
      const ignoreRes = ignore.map((entry) => globToRegExp(entry));
      const results: string[] = [];
      for (const entry of found.stdout.split("\n")) {
        if (!entry) continue;
        const relative = path.posix.relative(root, entry);
        if (!relative || relative.startsWith("..")) continue;
        if (ignoreRes.some((re) => re.test(relative))) continue;
        if (!patternRe.test(relative) && !(anyDepthRe && anyDepthRe.test(relative))) continue;
        results.push(entry);
        if (results.length >= limit) break;
      }
      return results;
    },
  };
}

function relativePathIncludesSlash(pattern: string): boolean {
  return pattern.includes("/");
}

/**
 * Container-backed grep. pi's grep tool delegates only isDirectory/readFile
 * to operations and always spawns host ripgrep for the search itself, which
 * cannot see the container filesystem — so this reimplements its output
 * contract on top of busybox grep (matches with -n, context via -C, binary
 * files skipped with -I).
 */
export async function runContainerGrep(
  sandbox: ContainerSandbox,
  params: GrepToolInput,
  signal?: AbortSignal,
): Promise<{
  content: Array<{ type: "text"; text: string }>;
  details?: { matchLimitReached?: number; linesTruncated?: boolean };
}> {
  if (signal?.aborted) throw new Error("Operation aborted");
  await sandbox.ensure();

  const search = toGuestPath(GUEST_WORKSPACE, params.path ?? ".");
  const probe = await sandbox.execWithRestart(["exec", sandbox.name, "test", "-e", search]);
  if (probe.exitCode !== 0) throw new Error(`Path not found: ${search}`);
  const dirProbe = await sandbox.execWithRestart(["exec", sandbox.name, "test", "-d", search]);
  const searchIsDir = dirProbe.exitCode === 0;

  const flags = `-HnI${params.ignoreCase ? "i" : ""}${params.literal ? "F" : ""}`;
  const contextValue = params.context && params.context > 0 ? params.context : 0;
  const contextFlag = contextValue > 0 ? ` -C "$3"` : "";
  // The pattern reaches grep as a positional parameter, so regex or shell
  // metacharacters in it can never be misinterpreted (even leading dashes).
  const script = `find "$2" \\( -name node_modules -o -name .git \\) -prune -o -type f -print0 | xargs -0 grep ${flags}${contextFlag} -e "$1"`;
  const result = await sandbox.execWithRestart([
    "exec",
    sandbox.name,
    "sh",
    "-c",
    script,
    "sh",
    params.pattern,
    search,
    String(contextValue),
  ]);

  type ParsedGrepLine = NonNullable<ReturnType<typeof parseGrepOutputLine>>;
  const matches: ParsedGrepLine[] = [];
  for (const line of result.stdout.split("\n")) {
    if (!line) continue;
    const parsed = parseGrepOutputLine(line);
    if (parsed && !parsed.isContext) matches.push(parsed);
  }
  if (matches.length === 0 && result.stderr.trim()) {
    throw new Error(result.stderr.trim());
  }

  const effectiveLimit = Math.max(1, params.limit ?? 100);
  const displayPath = (filePath: string): string => {
    if (searchIsDir) {
      const relative = path.posix.relative(search, filePath);
      if (relative && !relative.startsWith("..")) return relative;
    }
    return path.posix.basename(filePath);
  };
  const globFilter = params.glob
    ? (relative: string) => matchesToolGlob(params.glob as string, relative)
    : () => true;

  const outputLines: string[] = [];
  let linesTruncated = false;
  const fileCache = new Map<string, string[]>();
  const getFileLines = async (filePath: string): Promise<string[]> => {
    const cached = fileCache.get(filePath);
    if (cached) return cached;
    let lines: string[] = [];
    try {
      const content = await readFileFromContainer(sandbox, filePath);
      lines = content.toString("utf8").replace(/\r\n/g, "\n").split("\n");
    } catch {
      lines = [];
    }
    fileCache.set(filePath, lines);
    return lines;
  };
  const pushLine = (line: string, wasTruncated: boolean) => {
    if (wasTruncated) linesTruncated = true;
    outputLines.push(line);
  };

  const kept: Array<ParsedGrepLine & { relative: string }> = [];
  let matchLimitReached = false;
  for (const match of matches) {
    const relative = displayPath(match.filePath);
    if (!globFilter(relative)) continue;
    if (kept.length >= effectiveLimit) {
      matchLimitReached = true;
      break;
    }
    kept.push({ ...match, relative });
  }

  if (kept.length === 0) return { content: [{ type: "text", text: "No matches found" }] };

  for (const match of kept) {
    if (contextValue === 0) {
      const sanitized = match.text.replace(/\r/g, "");
      const { text, wasTruncated } = truncateGrepLine(sanitized);
      pushLine(`${match.relative}:${match.lineNumber}: ${text}`, wasTruncated);
      continue;
    }
    const lines = await getFileLines(match.filePath);
    if (lines.length === 0) {
      pushLine(`${match.relative}:${match.lineNumber}: (unable to read file)`, false);
      continue;
    }
    const start = Math.max(1, match.lineNumber - contextValue);
    const end = Math.min(lines.length, match.lineNumber + contextValue);
    for (let current = start; current <= end; current++) {
      const { text, wasTruncated } = truncateGrepLine(
        (lines[current - 1] ?? "").replace(/\r/g, ""),
      );
      pushLine(
        current === match.lineNumber
          ? `${match.relative}:${current}: ${text}`
          : `${match.relative}-${current}- ${text}`,
        wasTruncated,
      );
    }
  }

  const rawOutput = outputLines.join("\n");
  const truncation = truncateGrepOutput(rawOutput, 50 * 1024);
  const notices: string[] = [];
  if (matchLimitReached) {
    notices.push(
      `${effectiveLimit} matches limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
    );
  }
  if (truncation.truncated) notices.push(`50.0KB limit reached`);
  if (linesTruncated) {
    notices.push(`Some lines truncated to 500 chars. Use read tool to see full lines`);
  }
  let output = truncation.content;
  if (notices.length > 0) output += `\n\n[${notices.join(". ")}]`;
  return {
    content: [{ type: "text", text: output }],
    details:
      notices.length > 0
        ? {
            ...(matchLimitReached ? { matchLimitReached: effectiveLimit } : {}),
            ...(linesTruncated ? { linesTruncated: true } : {}),
          }
        : undefined,
  };
}

const GREP_MAX_LINE_LENGTH = 500;

function truncateGrepLine(line: string): {
  text: string;
  wasTruncated: boolean;
} {
  if (line.length <= GREP_MAX_LINE_LENGTH) return { text: line, wasTruncated: false };
  return {
    text: `${line.slice(0, GREP_MAX_LINE_LENGTH)}... [truncated]`,
    wasTruncated: true,
  };
}

/**
 * Byte-capped head truncation that never splits a line (mirrors pi's
 * truncateHead, which is not part of the package's public exports).
 */
function truncateGrepOutput(
  content: string,
  maxBytes: number,
): { content: string; truncated: boolean } {
  if (Buffer.byteLength(content, "utf8") <= maxBytes) return { content, truncated: false };
  const lines = content.split("\n");
  const kept: string[] = [];
  let bytes = 0;
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line, "utf8") + (kept.length > 0 ? 1 : 0);
    if (bytes + lineBytes > maxBytes) break;
    bytes += lineBytes;
    kept.push(line);
  }
  return { content: kept.join("\n"), truncated: true };
}

export function createContainerBashOps(
  sandbox: ContainerSandbox,
  localCwd: string,
): BashOperations {
  return {
    exec: async (command, cwd, { onData, signal, timeout, env }) => {
      if (signal?.aborted) throw new Error("aborted");
      await sandbox.ensure();

      const controller = new AbortController();
      const onAbort = () => controller.abort();
      signal?.addEventListener("abort", onAbort, { once: true });

      let timedOut = false;
      const timer =
        timeout && timeout > 0
          ? setTimeout(() => {
              timedOut = true;
              controller.abort();
            }, timeout * 1000)
          : undefined;

      const args = () => [
        "exec",
        "-w",
        toGuestPath(localCwd, cwd),
        ...containerEnvArgs(env, sandbox.guestHome),
        sandbox.name,
        sandbox.shellPath,
        "-lc",
        command,
      ];

      try {
        let result = await sandbox.exec(args(), {
          onData,
          abortSignal: controller.signal,
        });
        if (result.exitCode !== 0 && isStaleContainerError(sandbox.runtime, result.stderr)) {
          await sandbox.restart();
          result = await sandbox.exec(args(), {
            onData,
            abortSignal: controller.signal,
          });
        }
        return { exitCode: result.exitCode };
      } catch (error) {
        if (signal?.aborted) throw new Error("aborted");
        if (timedOut) throw new Error(`timeout:${timeout}`);
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}
