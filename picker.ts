import type { Picked, Row } from "./parts.ts";

/** What the picker needs from Pi, passed in so the tests run without Pi installed. */
export interface PickerDeps {
  theme: { fg(color: string, text: string): string; bold(text: string): string };
  keybindings: { matches(data: string, id: string): boolean };
  isWriteKey(data: string): boolean;
  width(text: string): number; // columns on screen, which is not the string's length for emoji or CJK
  fit(line: string, width: number): string;
  requestRender(): void;
}

const HINT = "↑/↓ to navigate · w to write to file · enter to copy · esc to cancel";
const TOGGLE_HINT = "↑/↓ to navigate · enter to change · esc to cancel";

export function createPicker(rows: Row[], deps: PickerDeps, done: (picked: Picked | undefined) => void) {
  let selected = 0;
  const labelWidth = Math.max(...rows.map((row) => deps.width(row.label)));
  const padded = (label: string) => label + " ".repeat(labelWidth - deps.width(label));

  const move = (step: number) => {
    selected = (selected + step + rows.length) % rows.length;
    deps.requestRender();
  };

  return {
    render(width: number): string[] {
      const { theme } = deps;
      const lines = [
        theme.fg("dim", "─".repeat(width)),
        `  ${theme.bold("Copy response")}`,
        "",
        ...rows.map((row, index) => {
          const label = index === selected ? theme.fg("accent", `❯ ${padded(row.label)}`) : `  ${padded(row.label)}`;
          return `  ${label}   ${theme.fg("muted", row.detail)}`;
        }),
        "",
        `  ${theme.fg("dim", rows[selected].kind === "toggle" ? TOGGLE_HINT : HINT)}`,
      ];
      return lines.map((line) => deps.fit(line, width));
    },

    handleInput(data: string): void {
      const keys = deps.keybindings;
      const row = rows[selected];
      if (keys.matches(data, "tui.select.up")) move(-1);
      else if (keys.matches(data, "tui.select.down")) move(1);
      else if (keys.matches(data, "tui.select.cancel")) done(undefined);
      else if (row.kind === "toggle") {
        if (keys.matches(data, "tui.select.confirm")) done({ action: "toggle" });
      } else if (keys.matches(data, "tui.select.confirm")) done({ action: "copy", choice: row });
      else if (deps.isWriteKey(data)) done({ action: "write", choice: row });
    },

    invalidate(): void {},
  };
}
