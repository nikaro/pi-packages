import { describe, expect, it } from "vitest";
import {
  applyTextEdits,
  collectWorkspaceEdits,
  hasOverlappingTextEdits,
  positionAt,
} from "../text-edits.ts";
import type { LspTextEdit } from "../types.ts";

function edit(
  startLine: number,
  startChar: number,
  endLine: number,
  endChar: number,
  newText: string,
): LspTextEdit {
  return {
    range: {
      start: { line: startLine, character: startChar },
      end: { line: endLine, character: endChar },
    },
    newText,
  };
}

describe("positionAt", () => {
  it("converts offsets to line/character positions", () => {
    const text = "ab\ncd\n";
    expect(positionAt(text, 0)).toEqual({ line: 0, character: 0 });
    expect(positionAt(text, 3)).toEqual({ line: 1, character: 0 });
    expect(positionAt(text, 5)).toEqual({ line: 1, character: 2 });
    expect(positionAt(text, 6)).toEqual({ line: 2, character: 0 });
    expect(positionAt(text, 100)).toEqual({ line: 2, character: 0 });
  });
});

describe("applyTextEdits", () => {
  it("applies edits in reverse document order", () => {
    const text = "one two three";
    const result = applyTextEdits(text, [edit(0, 0, 0, 3, "ONE"), edit(0, 8, 0, 13, "THREE")]);
    expect(result).toBe("ONE two THREE");
  });

  it("inserts without consuming text", () => {
    expect(applyTextEdits("abc", [edit(0, 1, 0, 1, "-")])).toBe("a-bc");
  });

  it("keeps later edits intact when an earlier one shifts offsets", () => {
    expect(applyTextEdits("abcdef", [edit(0, 0, 0, 1, "XX"), edit(0, 3, 0, 4, "Y")])).toBe(
      "XXbcYef",
    );
  });
});

describe("hasOverlappingTextEdits", () => {
  it("detects overlapping replacements", () => {
    expect(hasOverlappingTextEdits("abcd", [edit(0, 0, 0, 2, "x"), edit(0, 1, 0, 3, "y")])).toBe(
      true,
    );
    expect(hasOverlappingTextEdits("abcd", [edit(0, 0, 0, 2, "x"), edit(0, 2, 0, 3, "y")])).toBe(
      false,
    );
  });

  it("rejects insertions strictly inside a replacement", () => {
    expect(hasOverlappingTextEdits("abcd", [edit(0, 0, 0, 4, "x"), edit(0, 2, 0, 2, "y")])).toBe(
      true,
    );
    expect(hasOverlappingTextEdits("abcd", [edit(0, 0, 0, 4, "x"), edit(0, 0, 0, 0, "y")])).toBe(
      false,
    );
  });

  it("allows two insertions at the same position", () => {
    expect(hasOverlappingTextEdits("abc", [edit(0, 1, 0, 1, "x"), edit(0, 1, 0, 1, "y")])).toBe(
      false,
    );
  });
});

describe("collectWorkspaceEdits", () => {
  const uri = "file:///w/a.py";
  const other = "file:///w/b.py";
  const editA = edit(0, 0, 0, 0, "a");

  it("reads the changes map by URI", () => {
    expect(collectWorkspaceEdits({ changes: { [uri]: [editA] } }, uri)).toEqual([editA]);
    expect(collectWorkspaceEdits({ changes: { [other]: [editA] } }, uri)).toEqual([]);
  });

  it("filters documentChanges to the requested URI", () => {
    expect(
      collectWorkspaceEdits(
        {
          documentChanges: [
            { textDocument: { uri }, edits: [editA] },
            { textDocument: { uri: other }, edits: [editA] },
            { edits: [editA] },
          ],
        },
        uri,
      ),
    ).toEqual([editA]);
  });

  it("returns nothing without an edit", () => {
    expect(collectWorkspaceEdits(undefined, uri)).toEqual([]);
  });
});
