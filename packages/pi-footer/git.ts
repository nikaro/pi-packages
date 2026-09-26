import { execSync } from "child_process";
import { realpathSync } from "fs";

export interface GitStatus {
  staged: number;
  unstaged: number;
  untracked: number;
  ahead: number;
  behind: number;
}

const EMPTY_STATUS: GitStatus = { staged: 0, unstaged: 0, untracked: 0, ahead: 0, behind: 0 };

// A changed file counts as staged when the git index recorded one of these
// states for it, and as unstaged when the worktree did.
const STAGED_INDEX_STATES = ["A", "M", "D", "R", "C", "U", "T"];
const UNSTAGED_WORKTREE_STATES = ["M", "D", "U"];

// Git runs as a subprocess, far too slow for every footer render. Cache the
// result for 2 seconds; once the cache is stale, a refresh runs in the
// background while the footer keeps showing the old value.
const CACHE_TTL_MS = 2_000;

let statusCache: { value: GitStatus; at: number } | undefined;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;

function runGitStatus(): string {
  return execSync("git status --porcelain=v2 -uall", {
    cwd: process.cwd(),
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 2_000,
  });
}

/**
 * Turn `git status --porcelain=v2 -uall` output into counters. The relevant
 * line shapes:
 *
 *   "# branch.ab +3 -2"   3 commits ahead of upstream, 2 behind
 *   "1 AM path"           a change: index state A, worktree state M
 *   "2 XY ... path"       same, for renames and copies
 *   "? path"              an untracked file
 *
 * Anything else is ignored.
 */
function parseGitOutput(output: string): GitStatus {
  const status: GitStatus = { ...EMPTY_STATUS };
  for (const line of output.split("\n")) {
    if (line.startsWith("# branch.ab ")) {
      const parts = line.split(" ");
      const ahead = Number(parts[2]?.slice(1));
      const behind = Number(parts[3]?.slice(1));
      if (!Number.isNaN(ahead)) status.ahead = Math.max(0, ahead);
      if (!Number.isNaN(behind)) status.behind = Math.max(0, behind);
      continue;
    }

    if (line.startsWith("? ")) {
      status.untracked++;
      continue;
    }

    const change = line.match(/^\d+ (..)/);
    if (!change) continue;
    const indexState = change[1]![0]!;
    const worktreeState = change[1]![1]!;
    if (STAGED_INDEX_STATES.includes(indexState)) status.staged++;
    if (UNSTAGED_WORKTREE_STATES.includes(worktreeState)) status.unstaged++;
  }
  return status;
}

/** Refresh the status cache in the background so the footer never blocks on git. */
function scheduleRefresh(): void {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined;
    try {
      statusCache = { value: parseGitOutput(runGitStatus()), at: Date.now() };
    } catch {
      // git failed (not a repo, or git is missing). Bump the timestamp
      // anyway so a failing repo is retried once per cache TTL, not once
      // per render.
      statusCache = { value: statusCache?.value ?? EMPTY_STATUS, at: Date.now() };
    }
  }, 0);
}

export function getGitStatus(): GitStatus {
  if (statusCache) {
    if (Date.now() - statusCache.at < CACHE_TTL_MS) return statusCache.value;
    scheduleRefresh();
    return statusCache.value;
  }
  // First call in this process: fetch synchronously so the first render has
  // data, then keep the cache warm in the background.
  try {
    statusCache = { value: parseGitOutput(runGitStatus()), at: Date.now() };
  } catch {
    statusCache = { value: EMPTY_STATUS, at: Date.now() };
  }
  scheduleRefresh();
  return statusCache.value;
}

// Worktree membership cannot change while a session runs, so it is computed
// once per process.
let worktreeResult: boolean | undefined;

/**
 * True when the cwd is a linked git worktree (not the main clone). The main
 * clone, or a directory outside any git repo, is false.
 */
export function isInsideLinkedWorktree(): boolean {
  if (worktreeResult !== undefined) return worktreeResult;
  try {
    const output = execSync("git worktree list --porcelain", {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 2_000,
    });

    // The first porcelain entry is the main clone; only entries after it are
    // linked worktrees.
    const entries = output.trim().split("\n\n").filter(Boolean);
    const cwd = realpathSync(process.cwd());
    worktreeResult = entries.slice(1).some((entry) => {
      const path = entry
        .split("\n")
        .find((l) => l.startsWith("worktree "))
        ?.slice("worktree ".length);
      return path !== undefined && (cwd === path || cwd.startsWith(path + "/"));
    });
  } catch {
    worktreeResult = false;
  }
  return worktreeResult;
}
