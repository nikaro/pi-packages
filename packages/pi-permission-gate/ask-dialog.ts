import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";

/**
 * The subset of the SDK theme the dialog paints with.
 *
 * A structural slice rather than the full `Theme` so tests can pass a fake.
 */
export interface DialogTheme {
  fg(color: ThemeColor, text: string): string;
}

/** What is being asked, and the context the gate already knows. */
export interface AskDetails {
  surface: string;
  value: string;
  /** Context the ask surfaced with, if any — painted as explanation, not payload. */
  reason?: string;
}

export type AskChoice = "allow" | "deny" | "deny-reason";

const OPTIONS: readonly { label: string; choice: AskChoice }[] = [
  { label: "Allow", choice: "allow" },
  { label: "Deny", choice: "deny" },
  { label: "Deny with reason…", choice: "deny-reason" },
];

/**
 * Wrap one line at `width` columns.
 *
 * NOTE: character-count wrapping without word awareness — commands wrap
 * mid-token; pi-tui's `Text` word-wraps if that ever matters.
 */
function wrap(text: string, width: number): string[] {
  if (width <= 0 || text.length <= width) return [text];
  const lines: string[] = [];
  for (let at = 0; at < text.length; at += width) {
    lines.push(text.slice(at, at + width));
  }
  return lines;
}

/**
 * The permission ask as an inline TUI dialog.
 *
 * pi's own selector paints its whole title bold, so anything fed to
 * `ctx.ui.select` renders bold wall-to-wall; this component owns the paint
 * instead — accent header, plain value, accent-highlighted selection, muted
 * hints — mirroring the upstream @gotgenes/pi-permission-system dialog.
 */
export class AskDialog {
  private selected = 0;
  private readonly theme: DialogTheme;
  private readonly ask: AskDetails;
  private readonly done: (choice: AskChoice | undefined) => void;
  private readonly requestRender: () => void;

  constructor(
    theme: DialogTheme,
    ask: AskDetails,
    done: (choice: AskChoice | undefined) => void,
    requestRender: () => void,
  ) {
    this.theme = theme;
    this.ask = ask;
    this.done = done;
    this.requestRender = requestRender;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const theme = this.theme;
    // Painted with the injected theme, not DynamicBorder: the global theme it
    // reads is unreliable for jiti-loaded extensions
    const border = [theme.fg("border", "─".repeat(Math.max(1, width)))];
    const lines = [...border, ""];
    lines.push(theme.fg("accent", `Permission gate: ${this.ask.surface}`));
    for (const raw of this.ask.value.split("\n")) {
      for (const part of wrap(raw, width - 2)) {
        lines.push(`  ${part}`);
      }
    }
    if (this.ask.reason) {
      for (const part of wrap(this.ask.reason, width - 2)) {
        lines.push(theme.fg("muted", `  ${part}`));
      }
    }
    lines.push("");
    for (const [index, option] of OPTIONS.entries()) {
      const row = `${index === this.selected ? "▶" : " "} ${option.label}`;
      lines.push(index === this.selected ? theme.fg("accent", row) : row);
    }
    lines.push("");
    lines.push(theme.fg("muted", "↑/↓ move · enter confirm · esc deny"));
    lines.push("");
    lines.push(...border);
    return lines;
  }

  handleInput(data: string): void {
    if (matchesKey(data, "up") || matchesKey(data, "k")) {
      this.selected = Math.max(0, this.selected - 1);
    } else if (matchesKey(data, "down") || matchesKey(data, "j")) {
      this.selected = Math.min(OPTIONS.length - 1, this.selected + 1);
    } else if (matchesKey(data, "enter")) {
      this.done(OPTIONS[this.selected].choice);
      return;
    } else if (matchesKey(data, "escape")) {
      // Escape answers "deny, no reason" — the same contract as the selector's cancel
      this.done(undefined);
      return;
    } else {
      return;
    }
    this.requestRender();
  }
}
