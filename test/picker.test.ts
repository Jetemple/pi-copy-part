import { test } from "node:test";
import assert from "node:assert/strict";
import type { Picked, Row } from "../parts.ts";
import { createPicker } from "../picker.ts";

const ROWS: Row[] = [
  { kind: "full", label: "Full response", detail: "1636 chars · 26 lines", text: "everything" },
  { kind: "quote", label: "Hey there", detail: "quote · 3 lines", text: "Hey there\n\nThanks!" },
  { kind: "code", label: "ls -la", detail: "code · 1 line", text: "ls -la" },
  { kind: "toggle", label: "Use this picker for /copy", detail: "replaces Pi's input editor to catch /copy" },
];

// Keys are passed as plain names so the test reads like the keyboard.
const KEYMAP: Record<string, string> = {
  up: "tui.select.up",
  down: "tui.select.down",
  enter: "tui.select.confirm",
  esc: "tui.select.cancel",
};

function openPicker(rows: Row[] = ROWS, width: (text: string) => number = (text) => text.length) {
  const state = { results: [] as (Picked | undefined)[], renders: 0 };
  const picker = createPicker(
    rows,
    {
      theme: { fg: (_color, text) => text, bold: (text) => text },
      keybindings: { matches: (data, id) => KEYMAP[data] === id },
      isWriteKey: (data) => data === "w",
      width,
      fit: (line, max) => line.slice(0, max),
      requestRender: () => void (state.renders += 1),
    },
    (picked) => void state.results.push(picked),
  );
  return { picker, state };
}

// Press the keys on a fresh picker and return what it reported.
function press(...keys: string[]): (Picked | undefined)[] {
  const { picker, state } = openPicker();
  for (const key of keys) picker.handleInput(key);
  return state.results;
}

test("renders the picker with the full response selected first", () => {
  const { picker } = openPicker();
  assert.deepEqual(picker.render(80), [
    "─".repeat(80),
    "  Copy response",
    "",
    "  ❯ Full response               1636 chars · 26 lines",
    "    Hey there                   quote · 3 lines",
    "    ls -la                      code · 1 line",
    "    Use this picker for /copy   replaces Pi's input editor to catch /copy",
    "",
    "  ↑/↓ to navigate · w to write to file · enter to copy · esc to cancel",
  ]);
});

test("no rendered line is wider than the terminal", () => {
  const { picker } = openPicker();
  for (const line of picker.render(30)) assert.ok(line.length <= 30, line);
});

test("details line up when a label is wider on screen than its length", () => {
  const wide = (text: string) => Array.from(text).reduce((sum, char) => sum + (char > "\u2e7f" ? 2 : 1), 0);
  const rows: Row[] = [
    { kind: "quote", label: "日本語", detail: "quote · 1 line", text: "日本語" },
    { kind: "code", label: "abcdef", detail: "code · 1 line", text: "abcdef" },
  ];
  const lines = openPicker(rows, wide).picker.render(80);
  assert.equal(wide(lines[3].split("quote")[0]), wide(lines[4].split("code")[0]));
});

test("down then enter copies the second row", () => {
  const { picker, state } = openPicker();
  picker.handleInput("down");
  assert.equal(picker.render(80)[4], "  ❯ Hey there                   quote · 3 lines");
  picker.handleInput("enter");
  assert.deepEqual(state.results, [{ action: "copy", choice: ROWS[1] }]);
  assert.equal(state.renders, 1);
});

test("navigation wraps at both ends", () => {
  assert.deepEqual(press("up", "enter"), [{ action: "toggle" }]);
  assert.deepEqual(press("up", "down", "enter"), [{ action: "copy", choice: ROWS[0] }]);
});

test("w writes the selected row, esc cancels, other keys do nothing", () => {
  assert.deepEqual(press("x"), []);
  assert.deepEqual(press("w"), [{ action: "write", choice: ROWS[0] }]);
  assert.deepEqual(press("esc"), [undefined]);
});

test("on the toggle row, enter toggles, w does nothing, and the hint says so", () => {
  assert.deepEqual(press("up", "w"), []);
  assert.deepEqual(press("up", "enter"), [{ action: "toggle" }]);

  const { picker } = openPicker();
  picker.handleInput("up");
  assert.equal(picker.render(80).at(-1), "  ↑/↓ to navigate · enter to change · esc to cancel");
});
