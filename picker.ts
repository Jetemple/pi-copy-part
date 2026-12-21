/**
 * The "Copy response" picker:
 *
 *   Copy response
 *
 *   ❯ Full response               1636 chars · 26 lines
 *     Hey! Are you free to gra…   quote · 3 lines
 *     Use this picker for /copy   replaces Pi's input editor to catch /copy
 *
 *   ↑/↓ to navigate · w to write to file · enter to copy · esc to cancel
 *
 * Pi's theme, keybindings, and text helpers are passed in, so this file
 * imports nothing from Pi at runtime and runs under plain `node --test`.
 */

import type { Choice, Picked } from "./parts.ts";

export interface PickerDeps {
  theme: { fg(color: string, text: string): string; bold(text: string): string };
  keybindings: { matches(data: string, id: string): boolean };
  isKey(data: string, key: string): boolean; // pi-tui matchesKey
  fit(line: string, width: number): string; // pi-tui truncateToWidth
  requestRender(): void;
}

const HINT = "↑/↓ to navigate · w to write to file · enter to copy · esc to cancel";

export function createPicker(choices: Choice[], deps: PickerDeps, done: (picked: Picked | undefined) => void) {
  let selected = 0;
  const labelWidth = Math.max(...choices.map((choice) => choice.label.length));

  const move = (step: number) => {
    selected = (selected + step + choices.length) % choices.length;
    deps.requestRender();
  };

  return {
    render(width: number): string[] {
      const { theme } = deps;
      const rows = choices.map((choice, index) => {
        const label = choice.label.padEnd(labelWidth);
        const row = index === selected ? theme.fg("accent", `❯ ${label}`) : `  ${label}`;
        return `  ${row}   ${theme.fg("muted", choice.detail)}`;
      });
      const lines = [
        theme.fg("dim", "─".repeat(width)),
        `  ${theme.bold("Copy response")}`,
        "",
        ...rows,
        "",
        `  ${theme.fg("dim", HINT)}`,
      ];
      return lines.map((line) => deps.fit(line, width));
    },

    handleInput(data: string): void {
      const keys = deps.keybindings;
      const choice = choices[selected];
      const isToggle = choice.kind === "toggle";
      if (keys.matches(data, "tui.select.up")) move(-1);
      else if (keys.matches(data, "tui.select.down")) move(1);
      else if (keys.matches(data, "tui.select.confirm")) done({ action: isToggle ? "toggle" : "copy", choice });
      else if (keys.matches(data, "tui.select.cancel")) done(undefined);
      else if (deps.isKey(data, "w") && !isToggle) done({ action: "write", choice });
    },

    invalidate(): void {},
  };
}
