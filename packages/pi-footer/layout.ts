import { visibleWidth } from "@earendil-works/pi-tui";

/** Visible width of the " · " separator between footer sections. */
export const SEP_W = 3;

/** The separator itself. Colour it at the call site, not here. */
export const SEPARATOR = " · ";

/**
 * Pack footer sections into lines. Sections are kept whole — a line only
 * breaks between sections, never inside one. Everything fits on one line
 * when possible; otherwise sections wrap to as many lines as needed. A
 * single section wider than the terminal gets a line of its own, and the
 * caller clamps it as a last resort.
 */
export function packFooterLines(chunks: string[], width: number, sepWidth = 3): string[][] {
  if (chunks.length === 0) return [];
  if (width <= 0) return chunks.map((c) => [c]);

  const groups: string[][] = [];
  let group: string[] = [];
  let groupW = 0;

  for (const chunk of chunks) {
    const w = visibleWidth(chunk);
    if (group.length === 0) {
      group = [chunk];
      groupW = w;
    } else if (groupW + sepWidth + w <= width) {
      group.push(chunk);
      groupW += sepWidth + w;
    } else {
      groups.push(group);
      group = [chunk];
      groupW = w;
    }
  }
  if (group.length > 0) groups.push(group);
  return groups;
}
