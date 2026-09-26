import { describe, it, expect, vi, afterEach } from "vitest";

interface GitStatus {
  staged: number;
  unstaged: number;
  untracked: number;
  ahead: number;
  behind: number;
}

// git.ts caches results in module state, so every test loads a fresh module
// with execSync and realpathSync mocked.
describe("git status parsing", () => {
  let getGitStatus: () => GitStatus;
  let isInsideLinkedWorktree: () => boolean;

  async function loadModule(mockExecSync: ReturnType<typeof vi.fn>) {
    vi.resetModules();
    vi.doMock("child_process", () => ({
      execSync: mockExecSync,
    }));
    vi.doMock("fs", () => ({
      realpathSync: vi.fn((p: string) => p),
    }));
    const mod = await import("../git.ts");
    getGitStatus = mod.getGitStatus;
    isInsideLinkedWorktree = mod.isInsideLinkedWorktree;
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("empty output returns zero status", async () => {
    await loadModule(vi.fn(() => ""));
    expect(getGitStatus()).toEqual({ staged: 0, unstaged: 0, untracked: 0, ahead: 0, behind: 0 });
  });

  it("parses scored change lines", async () => {
    await loadModule(vi.fn(() => "1 AM file1.txt\n1  M file2.txt\n"));
    const result = getGitStatus();
    // "AM": staged (index A) and modified in the worktree → 1 staged, 1 unstaged.
    // " M": only modified in the worktree → 1 more unstaged.
    expect(result.staged).toBe(1);
    expect(result.unstaged).toBe(2);
  });

  it("parses rename change lines", async () => {
    await loadModule(vi.fn(() => "2 R. old.txt\0new.txt\n"));
    expect(getGitStatus().staged).toBe(1);
  });

  it("parses untracked lines", async () => {
    await loadModule(vi.fn(() => "? untracked1.txt\n? untracked2.txt\n"));
    expect(getGitStatus().untracked).toBe(2);
  });

  it("parses the branch.ab ahead/behind line", async () => {
    await loadModule(vi.fn(() => "# branch.head main\n# branch.ab +3 -2\n"));
    const result = getGitStatus();
    expect(result.ahead).toBe(3);
    expect(result.behind).toBe(2);
  });

  it("ignores a malformed branch.ab line", async () => {
    await loadModule(vi.fn(() => "# branch.ab +x -y\n"));
    const result = getGitStatus();
    expect(result.ahead).toBe(0);
    expect(result.behind).toBe(0);
  });

  it("ignores other branch header lines", async () => {
    await loadModule(
      vi.fn(() => "# branch.oid abc123\n# branch.head main\n# branch.upstream origin/main\n"),
    );
    expect(getGitStatus()).toEqual({ staged: 0, unstaged: 0, untracked: 0, ahead: 0, behind: 0 });
  });

  it("malformed lines are ignored gracefully", async () => {
    await loadModule(vi.fn(() => "this is not valid\n\n  \n1 AM valid.txt\n"));
    const result = getGitStatus();
    expect(result.staged).toBe(1);
    expect(result.unstaged).toBe(1);
  });

  it("a failing git command returns zero status without throwing", async () => {
    await loadModule(
      vi.fn(() => {
        throw new Error("git not found");
      }),
    );
    expect(() => getGitStatus()).not.toThrow();
    expect(getGitStatus()).toEqual({ staged: 0, unstaged: 0, untracked: 0, ahead: 0, behind: 0 });
  });

  // Arbitrary junk must never throw the parser.
  it.each([
    "",
    "   ",
    "\n\n\n",
    "1",
    "1 ",
    "?",
    "#",
    "1 AM",
    "u AA NMM file",
    "1 AM " + "x".repeat(500),
    "# branch.ab +",
    "# branch.ab +1",
  ])("junk input %j does not throw", async (output) => {
    await loadModule(vi.fn(() => output));
    expect(() => getGitStatus()).not.toThrow();
  });

  it("isInsideLinkedWorktree is false for a single (main) worktree", async () => {
    await loadModule(vi.fn(() => "head ref/heads/main\nworktree /path/to/repo\n"));
    expect(isInsideLinkedWorktree()).toBe(false);
  });

  it("isInsideLinkedWorktree is false when cwd is the main worktree", async () => {
    const cwd = process.cwd();
    await loadModule(
      vi.fn(
        () =>
          `worktree ${cwd}\nbranch refs/heads/main\n\nworktree /home/x/wt-other\nbranch refs/heads/other\n`,
      ),
    );
    expect(isInsideLinkedWorktree()).toBe(false);
  });

  it("isInsideLinkedWorktree is true when cwd is a linked worktree", async () => {
    const cwd = process.cwd();
    await loadModule(
      vi.fn(
        () =>
          "worktree /nope/main\nbranch refs/heads/other\n\n" +
          `worktree ${cwd}\n` +
          "branch refs/heads/feature/x\n",
      ),
    );
    expect(isInsideLinkedWorktree()).toBe(true);
  });

  it("isInsideLinkedWorktree is true for a detached-HEAD linked worktree", async () => {
    const cwd = process.cwd();
    await loadModule(
      vi.fn(
        () =>
          "worktree /nope/main\nbranch ref/heads/other\n\n" + `worktree ${cwd}\n` + "detached\n",
      ),
    );
    expect(isInsideLinkedWorktree()).toBe(true);
  });
});
