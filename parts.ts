/**
 * Pure helpers for the copy picker: find the quotes and code blocks in an
 * assistant message, list them as picker choices, and copy or save the one
 * picked. Nothing here imports Pi at runtime, so it runs under plain
 * `node --test`.
 */

import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface Part {
  kind: "quote" | "code";
  text: string;
}

/**
 * Whether /copy opens the picker in this session.
 * "displaced": the setting is on, but another extension's editor is in place.
 */
export type TakeOver = "off" | "on" | "displaced";

/** One row in the picker. */
export interface Choice {
  kind: "full" | "quote" | "code" | "toggle"; // toggle = the row that turns the /copy takeover on or off
  label: string;
  detail: string;
  text: string;
}

/** What the user did in the picker. */
export interface Picked {
  action: "copy" | "write" | "toggle";
  choice: Choice;
}

export interface CopyDeps {
  pick(choices: Choice[]): Promise<Picked | undefined>;
  copy(text: string): Promise<void>;
  write(choice: Choice): string; // returns the path written
  getTakeOver(): TakeOver;
  setTakeOver(value: boolean): void; // also tells the user what changed
  notify(message: string, level?: "info" | "warning" | "error"): void;
}

const LABEL_CHARS = 40;

// A quote or fence can sit inside list items: any indentation, then any list markers.
const CONTAINER = String.raw`[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*`;
// Backtick fences cannot have a backtick later on the line; that is inline code like ```ls```.
const FENCE_OPEN = new RegExp("^(" + CONTAINER + ")(?:(`{3,})[^`]*|(~{3,}).*)$");
const FENCE_CLOSE = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/;
const QUOTE_LINE = new RegExp(`^(${CONTAINER})> ?`);
// A heading, list item or horizontal rule. These start something new after a quote.
const STARTS_BLOCK = /^[ \t]*(#{1,6}([ \t]|$)|([-*+]|\d{1,9}[.)])([ \t]|$)|([-*_][ \t]*){3,}$)/;

/**
 * Markdown lets a quote's paragraph run on into a following line that has no
 * ">" marker. A quote that holds a code block ends at its last marked line.
 */
function continuesQuote(quote: string[], line: string): boolean {
  const last = quote.at(-1);
  if (last === undefined || !last.trim() || !line.trim()) return false;
  if (quote.some((quoted) => FENCE_OPEN.test(quoted))) return false;
  return !STARTS_BLOCK.test(line);
}

/**
 * Blockquotes and fenced code blocks, in the order they appear. Code and
 * quotes inside a quote are listed right after that quote.
 */
export function extractParts(markdown: string): Part[] {
  const parts: Part[] = [];
  let fence: { marker: string; indent: number } | null = null; // set while inside a code block
  let code: string[] = [];
  let quote: string[] = [];

  const endCode = () => {
    const text = code.join("\n"); // kept exactly: indentation matters in code
    if (text.trim()) parts.push({ kind: "code", text });
    fence = null;
    code = [];
  };
  const endQuote = () => {
    // Drop blank lines before the first line and whitespace after the last, nothing else.
    const text = quote.join("\n").replace(/^(\s*\n)+/, "").trimEnd();
    quote = [];
    if (!text) return;
    parts.push({ kind: "quote", text });
    parts.push(...extractParts(text));
  };

  // Windows line endings would otherwise leave a stray \r on every copied line.
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    if (fence !== null) {
      // A fence closes on a line of the same character, at least as long as
      // the opening, and indented no more than three spaces past it.
      const closing = line.match(FENCE_CLOSE);
      const closes =
        closing !== null &&
        closing[2][0] === fence.marker[0] &&
        closing[2].length >= fence.marker.length &&
        closing[1].length <= fence.indent + 3;
      if (closes) {
        endCode();
      } else {
        // An indented fence (inside a list, say) indents its content by the same amount.
        code.push(line.replace(new RegExp(`^[ \\t]{0,${fence.indent}}`), ""));
      }
      continue;
    }

    const opening = line.match(FENCE_OPEN);
    const quoted = line.match(QUOTE_LINE);
    if (opening) {
      endQuote();
      fence = { marker: opening[2] ?? opening[3], indent: opening[1].length };
    } else if (quoted) {
      if (quoted[1].trim()) endQuote(); // a list marker: this quote belongs to a new list item
      quote.push(line.slice(quoted[0].length));
    } else if (continuesQuote(quote, line)) {
      quote.push(line.trim());
    } else {
      endQuote();
    }
  }

  endQuote();
  if (fence !== null) endCode(); // fence never closed: still offer it
  return parts;
}

/**
 * Text of the last assistant reply, chosen the way Pi's own /copy chooses it:
 * a reply with no text is skipped unless it ended normally.
 */
export function lastAssistantText(entries: readonly any[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const message = entries[i]?.type === "message" ? entries[i].message : undefined;
    if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;

    const text = message.content
      .filter((block: any) => block.type === "text")
      .map((block: any) => block.text)
      .join("");
    // Blank lines at the start go, but the first line keeps its indentation.
    if (text.trim()) return text.replace(/^(\s*\n)+/, "").trimEnd();
    if (message.stopReason === "stop") return undefined; // a finished reply with no text is still the last reply
  }
  return undefined;
}

function lineCount(text: string): string {
  const lines = text.split("\n").length;
  return lines === 1 ? "1 line" : `${lines} lines`;
}

// Terminal escape sequences: "ESC [ ... letter" (colors, cursor moves) and "ESC ] ... BEL" (titles, links).
const ESCAPE_SEQUENCE = /\x1b\[[0-?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g;
const CONTROL_CHAR = /[\x00-\x1f\x7f-\x9f]/g;

/** A line made safe to draw in the terminal. A response can quote raw terminal output. */
function printable(line: string): string {
  return line.replace(ESCAPE_SEQUENCE, "").replace(/\t/g, " ").replace(CONTROL_CHAR, "").trim();
}

/** A part's first line with visible text, shortened to fit the picker. Only the label changes, never the copied text. */
function partLabel(text: string): string {
  const first = text.split("\n").map(printable).find((line) => line) ?? "(no visible text)";
  // Count whole characters, so an emoji is never cut in half.
  const chars = Array.from(new Intl.Segmenter().segment(first), (part) => part.segment);
  return chars.length > LABEL_CHARS ? `${chars.slice(0, LABEL_CHARS - 1).join("")}…` : first;
}

const TOGGLE_ROWS: Record<TakeOver, { label: string; detail: string }> = {
  off: { label: "Use this picker for /copy", detail: "replaces Pi's input editor to catch /copy" },
  on: { label: "Always copy full response", detail: "hand /copy back to Pi (undo with /cp)" },
  displaced: {
    label: "Always copy full response",
    detail: "another editor is active; /copy may be Pi's",
  },
};

/**
 * "Full response" first, one choice per quote or code block, then the row
 * that turns the /copy takeover on or off.
 */
export function buildChoices(message: string, takeOver: TakeOver): Choice[] {
  const full: Choice = {
    kind: "full",
    label: "Full response",
    detail: `${message.length} chars · ${lineCount(message)}`,
    text: message,
  };
  const parts = extractParts(message).map(
    (part): Choice => ({
      kind: part.kind,
      label: partLabel(part.text),
      detail: `${part.kind} · ${lineCount(part.text)}`,
      text: part.text,
    }),
  );
  const toggle: Choice = { kind: "toggle", ...TOGGLE_ROWS[takeOver], text: "" };
  return [full, ...parts, toggle];
}

/**
 * Whether the saved setting says /copy should open the picker. A missing,
 * unreadable or malformed file means no, so a bad file never breaks /cp.
 */
export function readTakeOver(path: string): boolean {
  try {
    return JSON.parse(readFileSync(path, "utf8"))?.takeOverCopy === true;
  } catch {
    return false;
  }
}

/** Save the setting. The file is swapped in one step, so a failed write leaves the old one in place. */
export function writeTakeOver(path: string, value: boolean): void {
  mkdirSync(dirname(path), { recursive: true });
  const draft = `${path}.${process.pid}.tmp`;
  writeFileSync(draft, `${JSON.stringify({ takeOverCopy: value }, null, 2)}\n`);
  renameSync(draft, path);
}

/**
 * Wrap the editor's submit handler so a submitted "/copy" opens the picker.
 * `openPicker` returns false to leave "/copy" to Pi's built-in command.
 */
export function interceptCopy(hostSubmit: ((text: string) => void) | undefined, openPicker: () => boolean) {
  return (text: string): void => {
    if (text.trim() === "/copy" && openPicker()) return;
    hostSubmit?.(text);
  };
}

/**
 * Save a choice in a new folder under `parentDir` and return the file's path.
 * The folder and file are created for the current user only, since a response
 * can hold anything.
 */
export function writeChoice(choice: Choice, parentDir: string, now: Date = new Date()): string {
  const dir = mkdtempSync(join(parentDir, "pi-copy-")); // random name, owner-only
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const path = join(dir, `${stamp}.${choice.kind === "code" ? "txt" : "md"}`);
  const text = choice.text.endsWith("\n") ? choice.text : `${choice.text}\n`;
  writeFileSync(path, text, { mode: 0o600, flag: "wx" }); // wx: fail rather than overwrite
  return path;
}

/**
 * Open the picker on the last assistant message, then act on the pick.
 * With no quotes or code blocks it copies the full response without a
 * picker, unless `forcePicker` is set (/cp, so the toggle row stays reachable).
 */
export async function copyFromLast(entries: readonly any[], deps: CopyDeps, forcePicker = false): Promise<void> {
  const message = lastAssistantText(entries);
  if (!message) {
    deps.notify("No agent messages to copy yet.", "error");
    return;
  }

  const takeOver = deps.getTakeOver();
  const choices = buildChoices(message, takeOver);
  const hasParts = choices.length > 2; // more than "Full response" and the toggle
  if (!hasParts && !forcePicker) {
    await deps.copy(message);
    deps.notify(`No quotes or code blocks; copied the full response (${choices[0].detail}).`, "info");
    return;
  }

  const picked = await deps.pick(choices);
  if (!picked) return; // cancelled

  const { choice } = picked;
  if (picked.action === "toggle") {
    deps.setTakeOver(takeOver === "off");
    return;
  }
  if (picked.action === "write") {
    deps.notify(`Wrote ${deps.write(choice)}`, "info");
    return;
  }
  await deps.copy(choice.text);
  deps.notify(`Copied to clipboard: ${choice.label} (${choice.detail})`, "info");
}
