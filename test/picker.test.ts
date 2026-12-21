import { test } from "node:test";
import assert from "node:assert/strict";
import type { Choice, Picked } from "../parts.ts";
import { createPicker } from "../picker.ts";

const CHOICES: Choice[] = [
  { kind: "full", label: "Full response", detail: "1636 chars · 26 lines", text: "everything" },
  { kind: "quote", label: "Hey there", detail: "quote · 3 lines", text: "Hey there\n\nThanks!" },
  { kind: "code", label: "ls -la", detail: "code · 1 line", text: "ls -la" },
  { kind: "toggle", label: "Use this picker for /copy", detail: "replaces Pi's input editor to catch /copy", text: "" },
];

// Keys are passed as plain names so the test reads like the keyboard.
const KEYMAP: Record<string, string> = {
  up: "tui.select.up",
  down: "tui.select.down",
  enter: "tui.select.confirm",
  esc: "tui.select.cancel",
};

function openPicker() {
  const state = { results: [] as (Picked | undefined)[], renders: 0 };
  const picker = createPicker(
    CHOICES,
    {
      theme: { fg: (_color, text) => text, bold: (text) => text },
      keybindings: { matches: (data, id) => KEYMAP[data] === id },
      isKey: (data, key) => data === key,
      fit: (line, width) => line.slice(0, width),
      requestRender: () => void (state.renders += 1),
    },
    (picked) => void state.results.push(picked),
  );
  return { picker, state };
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

test("down then enter copies the second row", () => {
  const { picker, state } = openPicker();
  picker.handleInput("down");
  assert.equal(picker.render(80)[4], "  ❯ Hey there                   quote · 3 lines");
  picker.handleInput("enter");
  assert.deepEqual(state.results, [{ action: "copy", choice: CHOICES[1] }]);
  assert.equal(state.renders, 1);
});

test("navigation wraps at both ends", () => {
  const { picker, state } = openPicker();
  picker.handleInput("up");
  picker.handleInput("enter");
  picker.handleInput("down");
  picker.handleInput("enter");
  assert.deepEqual(
    state.results.map((picked) => picked?.choice.label),
    ["Use this picker for /copy", "Full response"],
  );
});

test("w writes the selected row, esc cancels, other keys do nothing", () => {
  const { picker, state } = openPicker();
  picker.handleInput("x");
  assert.deepEqual(state.results, []);
  picker.handleInput("w");
  picker.handleInput("esc");
  assert.deepEqual(state.results, [{ action: "write", choice: CHOICES[0] }, undefined]);
});

test("on the toggle row, enter toggles and w does nothing", () => {
  const { picker, state } = openPicker();
  picker.handleInput("up");
  picker.handleInput("w");
  assert.deepEqual(state.results, []);
  picker.handleInput("enter");
  assert.deepEqual(state.results, [{ action: "toggle", choice: CHOICES[3] }]);
});
