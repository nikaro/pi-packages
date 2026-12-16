import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";

/**
 * The small slice of the SDK theme the dialog needs. Kept as its own type
 * so tests can pass a fake instead of the full theme.
 */
export interface DialogTheme {
  fg(color: ThemeColor, text: string): string;
}

/** What is being asked: the surface, the command or path, and why, if known. */
interface AskDetails {
  surface: string;
  value: string;
  /** Why the gate is asking, when it knows. Shown as a hint only. */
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
 * NOTE: cuts by character count, so a long word can be split in the middle;
 * pi-tui's Text component word-wraps if that ever matters.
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
 * The ask dialog shown in the TUI.
 *
 * pi's built-in selector paints its whole title bold, which made asks hard
 * to read, so this dialog draws itself: a colored header, the command or
 * path in plain text, and a small menu.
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

  // Required by the TUI's Component contract: called on theme changes even
  // though this dialog has no cached rendering state
  // fallow-ignore-next-line unused-class-member
  invalidate(): void {}

  render(width: number): string[] {
    const theme = this.theme;
    // Use the theme passed in; global theme lookups are unreliable in
    // extensions loaded from TypeScript source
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
      // Escape means deny without a reason, like cancelling the built-in selector
      this.done(undefined);
      return;
    } else {
      return;
    }
    this.requestRender();
  }
}
