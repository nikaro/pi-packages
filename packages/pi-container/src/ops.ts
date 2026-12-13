import path from "node:path";
import {
  DEFAULT_MAX_BYTES,
  formatSize,
  truncateHead,
  truncateLine,
} from "@earendil-works/pi-coding-agent";
import type {
  BashOperations,
  EditOperations,
  FindOperations,
  GrepToolDetails,
  GrepToolInput,
  LsOperations,
  ReadOperations,
  WriteOperations,
} from "@earendil-works/pi-coding-agent";
import { containerEnvArgs } from "./env.ts";
import { compileToolGlob, toGuestPath } from "./paths.ts";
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
 * Find operations delegated to fd inside the container, mirroring pi's
 * fd-backed find: relative path patterns anchor to the search directory,
 * patterns without "/" match file names at any depth, a leading "./" is
 * dropped, and smart case, dotfiles and .gitignore handling come from fd
 * itself. NOTE: pi's custom-operations contract passes ignore entries
 * (node_modules, .git) that fd applies only via .gitignore inside git
 * repos, so they are filtered after fd — when fd counts pruned files first
 * outside a repo, the filtered result can fall below the limit with more
 * matches remaining.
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
      const args = ["--color=never", "--hidden"];
      if (!(await isInsideGitRepo(sandbox, root))) args.push("--no-require-git");
      // fd's full paths never contain "/./", so "./src/*.ts" would find nothing.
      let effectivePattern = pattern.replace(/^(?:\.\/)+/, "");
      const isPathPattern = effectivePattern.includes("/");
      const isRelativePathPattern = isPathPattern && !path.posix.isAbsolute(effectivePattern);
      args.push("--glob", "--max-results", String(limit));
      if (isPathPattern) args.push("--full-path");
      if (isRelativePathPattern) {
        // fd matches --full-path globs against the absolute candidate path, so
        // a relative path pattern is prefixed with the glob-escaped search path.
        // Smart case follows the user's pattern, not the search path's letters.
        const ignoreCase = effectivePattern === effectivePattern.toLowerCase();
        const escapedRoot = root.replace(/\/+$/, "").replace(/[\\*?[\]{}]/g, "\\$&");
        effectivePattern = `${escapedRoot}/${effectivePattern}`;
        if (ignoreCase) args.push("--ignore-case");
      }
      args.push("--", effectivePattern, root);
      const result = await sandbox.execWithRestart(["exec", sandbox.name, "fd", ...args]);
      if (result.exitCode !== null && result.exitCode !== 0) {
        throw new Error(result.stderr.trim() || `fd exited with code ${result.exitCode}`);
      }
      const ignoreMatchers = ignore.map((entry) => compileToolGlob(entry));
      const results: string[] = [];
      for (const raw of result.stdout.split("\n")) {
        const line = raw.replace(/\r$/, "").trim();
        if (!line) continue;
        const relative = path.posix.relative(root, line);
        if (!relative || relative.startsWith("..")) continue;
        if (ignoreMatchers.some((matches) => matches(relative))) continue;
        results.push(line);
        if (results.length >= limit) break;
      }
      return results;
    },
  };
}

/**
 * Walk guest paths up the tree probing for .git through the container,
 * mirroring pi's host-side pathExists walk: fd applies .gitignore rules
 * only when a repo root exists at or above the search path.
 */
async function isInsideGitRepo(sandbox: ContainerSandbox, root: string): Promise<boolean> {
  for (let current = root; ;) {
    const probe = await sandbox.execWithRestart([
      "exec",
      sandbox.name,
      "test",
      "-e",
      path.posix.join(current, ".git"),
    ]);
    if (probe.exitCode === 0) return true;
    const parent = path.posix.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/**
 * Container-backed grep. pi's grep tool only delegates isDirectory to
 * operations and always spawns the host ripgrep, which cannot see the
 * container filesystem — so rg runs inside the container with pi's exact
 * arguments, and its JSON event stream is replayed into pi's output
 * contract. NOTE: pi kills its rg child once a match past the limit proves
 * the cut; container exec is buffered, so rg always scans everything —
 * same results, slower on huge trees.
 */
/** Mirrors pi's unexported GREP_MAX_LINE_LENGTH: truncateLine() defaults to it. */
const GREP_MAX_LINE_LENGTH = 500;

export async function runContainerGrep(
  sandbox: ContainerSandbox,
  params: GrepToolInput,
  signal?: AbortSignal,
): Promise<{
  content: Array<{ type: "text"; text: string }>;
  details?: GrepToolDetails;
}> {
  if (signal?.aborted) throw new Error("Operation aborted");
  await sandbox.ensure();

  const search = toGuestPath(sandbox.localCwd, params.path ?? ".");
  const probe = await sandbox.execWithRestart(["exec", sandbox.name, "test", "-e", search]);
  if (probe.exitCode !== 0) throw new Error(`Path not found: ${search}`);
  const dirProbe = await sandbox.execWithRestart(["exec", sandbox.name, "test", "-d", search]);
  const isDirectory = dirProbe.exitCode === 0;

  // Clamp so String() never yields exponent notation, which rg rejects.
  const contextValue =
    params.context && params.context > 0
      ? Math.min(Math.floor(params.context), Number.MAX_SAFE_INTEGER)
      : 0;
  const effectiveLimit = Math.max(1, Math.floor(params.limit ?? 100));

  // --no-config: the tool contract (literal, glob, limit, ...) must not depend
  // on ambient user config like RIPGREP_CONFIG_PATH.
  const args = ["--no-config", "--json", "--line-number", "--color=never", "--hidden"];
  if (params.ignoreCase) args.push("--ignore-case");
  if (params.literal) args.push("--fixed-strings");
  // rg never matches a leading "./" ("./src/*.ts" finds nothing), so drop it; "!" negates.
  if (params.glob) args.push("--glob", params.glob.replace(/^(!?)(?:\.\/)+/, "$1"));
  if (contextValue > 0) args.push("--context", String(contextValue));
  // rg roots --glob at its own cwd, so a directory search runs inside searchPath.
  args.push("--", params.pattern, isDirectory ? "." : search);
  const execPrefix = isDirectory ? ["exec", "-w", search, sandbox.name] : ["exec", sandbox.name];
  const result = await sandbox.execWithRestart([...execPrefix, "rg", ...args]);
  if (signal?.aborted) throw new Error("Operation aborted");
  if (result.exitCode !== null && result.exitCode !== 0 && result.exitCode !== 1) {
    throw new Error(result.stderr.trim() || `ripgrep exited with code ${result.exitCode}`);
  }

  const formatPath = (filePath: string): string => {
    if (isDirectory) {
      const relative = path.posix.relative(search, path.posix.resolve(search, filePath));
      if (relative && !relative.startsWith("..")) return relative;
    }
    return path.posix.basename(filePath);
  };

  const outputLines: string[] = [];
  let linesTruncated = false;
  let matchCount = 0;
  let matchLimitReached = false;
  // Byte size of all output, including lines past the byte cap that are counted but not stored.
  let outputBytes = 0;
  let outputLineCount = 0;
  let lastFile: string | undefined;
  // Set at the last allowed match: rg still emits that match's trailing
  // context, kept up to trailingContextEnd, while the limit notice fires
  // only on proof of one more match.
  let limitHit = false;
  let trailingContextEnd = 0;
  const pushLine = (filePath: string, lineNumber: number, lineText: string, isMatch: boolean) => {
    lastFile = filePath;
    const relativePath = formatPath(filePath);
    // Strip only the line terminator: a lone CR inside a line is content, as in the read tool.
    const sanitized = lineText.replace(/\r?\n?$/, "");
    const { text: truncatedText, wasTruncated } = truncateLine(sanitized);
    if (wasTruncated) linesTruncated = true;
    const line = isMatch
      ? `${relativePath}:${lineNumber}: ${truncatedText}`
      : `${relativePath}-${lineNumber}- ${truncatedText}`;
    // Byte truncation drops everything past the cap, so keep counting but stop storing.
    if (outputBytes - 1 <= DEFAULT_MAX_BYTES) outputLines.push(line);
    outputBytes += Buffer.byteLength(line, "utf8") + 1;
    outputLineCount++;
  };

  for (const raw of result.stdout.split("\n")) {
    if (!raw.trim()) continue;
    let event: {
      type?: string;
      data?: {
        path?: { text?: string; bytes?: string };
        lines?: { text?: string; bytes?: string };
        line_number?: number;
      };
    };
    try {
      event = JSON.parse(raw);
    } catch {
      continue;
    }
    const isMatch = event.type === "match";
    if (!isMatch && event.type !== "context") continue;
    const filePath = decodeRgText(event.data?.path);
    const lineNumber = event.data?.line_number;
    if (!filePath || typeof lineNumber !== "number") continue;
    const lineText = decodeRgText(event.data?.lines);
    if (!limitHit) {
      pushLine(filePath, lineNumber, lineText, isMatch);
      if (!isMatch) continue;
      matchCount++;
      if (matchCount >= effectiveLimit) {
        limitHit = true;
        trailingContextEnd = lineNumber + contextValue;
      }
      continue;
    }
    const inWindow = filePath === lastFile && lineNumber <= trailingContextEnd;
    // A match inside the last match's trailing context is shown as context.
    if (inWindow) pushLine(filePath, lineNumber, lineText, false);
    // Only another match proves that the limit cut results off.
    if (isMatch) matchLimitReached = true;
  }

  if (matchCount === 0) {
    return { content: [{ type: "text", text: "No matches found" }] };
  }

  const rawOutput = outputLines.join("\n");
  // Apply byte truncation; the match limit already capped rows.
  const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });
  truncation.totalLines = outputLineCount;
  truncation.totalBytes = outputBytes - 1;
  let output = truncation.content;
  const details: GrepToolDetails = {};
  const notices: string[] = [];
  if (matchLimitReached) {
    notices.push(
      `${effectiveLimit} matches limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
    );
    details.matchLimitReached = effectiveLimit;
  }
  if (truncation.truncated) {
    notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
    details.truncation = truncation;
  }
  if (linesTruncated) {
    notices.push(
      `Some lines truncated to ${GREP_MAX_LINE_LENGTH} chars. Use read tool to see full lines`,
    );
    details.linesTruncated = true;
  }
  if (notices.length > 0) output += `\n\n[${notices.join(". ")}]`;
  return {
    content: [{ type: "text", text: output }],
    details: Object.keys(details).length > 0 ? details : undefined,
  };
}

/** Decode a ripgrep JSON text field (path or line). Non-UTF-8 data arrives base64-encoded in `bytes`. */
function decodeRgText(data: { text?: string; bytes?: string } | undefined): string {
  if (typeof data?.text === "string") return data.text;
  if (typeof data?.bytes === "string") return Buffer.from(data.bytes, "base64").toString("utf8");
  return "";
}

export function createContainerBashOps(
  sandbox: ContainerSandbox,
  localCwd: string,
  forwardedEnv: string[] = [],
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
        ...containerEnvArgs(env, forwardedEnv),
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
