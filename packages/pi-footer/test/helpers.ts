// Strip SGR colour codes — the only escapes the footer produces — so tests
// can assert on the visible text of a rendered line.
export function stripSgr(s: string): string {
  // eslint-disable-next-line no-control-regex -- stripping ANSI codes is the whole point
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}
