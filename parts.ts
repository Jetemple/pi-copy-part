import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export interface Part {
  kind: "quote" | "code";
  text: string;
}

/** "displaced": the setting is on, but another extension's editor is in place, so /copy is not ours. */
export type TakeOver = "off" | "on" | "displaced";

export interface Choice {
  kind: "full" | "quote" | "code";
  label: string;
  detail: string;
  text: string;
}

/** The picker's last row, which turns the /copy takeover on or off. */
export interface Toggle {
  kind: "toggle";
  label: string;
  detail: string;
}

export type Row = Choice | Toggle;

export type Picked = { action: "copy" | "write"; choice: Choice } | { action: "toggle" };

export interface CopyDeps {
  pick(rows: Row[]): Promise<Picked | undefined>;
  copy(text: string): Promise<void>;
  write(choice: Choice): string; // returns the path written
  getTakeOver(): TakeOver;
  setTakeOver(value: boolean): void;
  notify(message: string, level?: "info" | "warning" | "error"): void;
}

const LABEL_CHARS = 40;

// A quote or fence can sit inside list items: any indentation, then any list markers.
const CONTAINER = String.raw`[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*`;
// A backtick fence cannot have a backtick later on the line; that is inline code like ```ls```.
const FENCE_OPEN = new RegExp("^(" + CONTAINER + ")(?:(`{3,})[^`]*|(~{3,}).*)$");
const FENCE_CLOSE = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/;
const QUOTE_LINE = new RegExp(`^(${CONTAINER})> ?`);
const HEADING_OR_RULE = /^[ \t]*(#{1,6}([ \t]|$)|([-*_][ \t]*){3,}$)/;
const LIST_ITEM = /^[ \t]*([-*+]|\d{1,9}[.)])([ \t]|$)/;

// Markdown lets a quoted paragraph run on into a following line that has no ">".
function continuesQuote(quote: string[], line: string): boolean {
  const last = quote.at(-1);
  if (!last?.trim() || !line.trim()) return false;
  if (HEADING_OR_RULE.test(last)) return false; // only a paragraph runs on
  if (HEADING_OR_RULE.test(line) || LIST_ITEM.test(line)) return false;
  // After a quoted code block there is no telling prose from code, so the quote ends at its last ">" line.
  return !quote.some((quoted) => FENCE_OPEN.test(quoted));
}

// Blank lines before the first line and whitespace after the last go. The first line keeps its indentation.
function trimEdges(text: string): string {
  return text.replace(/^(\s*\n)+/, "").trimEnd();
}

// A fence inside a list indents its content by the same amount. Only spaces
// are removed: a tab belongs to the code (a Makefile recipe, say).
function dedent(line: string, indent: number): string {
  let start = 0;
  while (start < indent && line[start] === " ") start++;
  return line.slice(start);
}

/**
 * Blockquotes and fenced code blocks, in the order they appear. Code and
 * quotes inside a quote are listed right after that quote.
 */
export function extractParts(markdown: string): Part[] {
  const parts: Part[] = [];
  let fence: { marker: string; indent: number } | null = null;
  let code: string[] = [];
  let quote: string[] = [];
  let quoteIndent = 0;

  const endCode = () => {
    const text = code.join("\n");
    if (text.trim()) parts.push({ kind: "code", text });
    fence = null;
    code = [];
  };
  const endQuote = () => {
    const text = trimEdges(quote.join("\n"));
    quote = [];
    if (!text) return;
    parts.push({ kind: "quote", text });
    parts.push(...extractParts(text));
  };

  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    if (fence !== null) {
      // A fence line indented past the opening one is content, such as an
      // example fence shown inside a list.
      const closing = line.match(FENCE_CLOSE);
      const closes =
        closing !== null &&
        closing[2][0] === fence.marker[0] &&
        closing[2].length >= fence.marker.length &&
        closing[1].length <= Math.max(fence.indent, 3);
      if (closes) endCode();
      else code.push(dedent(line, fence.indent));
      continue;
    }

    const opening = line.match(FENCE_OPEN);
    const quoted = line.match(QUOTE_LINE);
    if (opening) {
      endQuote();
      fence = { marker: opening[2] ?? opening[3], indent: opening[1].length };
    } else if (quoted) {
      // A list marker, or less indentation than the quote began with, starts a new quote.
      const prefix = quoted[1];
      if (prefix.trim() || prefix.length < quoteIndent) endQuote();
      if (quote.length === 0) quoteIndent = prefix.length;
      quote.push(line.slice(quoted[0].length));
    } else if (continuesQuote(quote, line)) {
      quote.push(line.trim());
    } else {
      endQuote();
    }
  }

  endQuote();
  if (fence !== null) endCode(); // never closed: still offer it
  return parts;
}

/** Text of the last assistant reply, chosen the way Pi's own /copy chooses it. */
export function lastAssistantText(entries: readonly SessionEntry[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;

    let text = "";
    for (const block of entry.message.content) {
      if (block.type === "text") text += block.text;
    }
    if (text.trim()) return trimEdges(text);
    // A reply that finished with no text is still the last reply. Tool calls and aborted turns are skipped.
    if (entry.message.stopReason === "stop") return undefined;
  }
  return undefined;
}

function lineCount(text: string): string {
  const lines = text.split("\n").length;
  return lines === 1 ? "1 line" : `${lines} lines`;
}

const CONTROL_CHAR = /[\x00-\x1f\x7f-\x9f]/g;
const graphemes = new Intl.Segmenter();

// A response can quote raw terminal output, which must not reach the terminal from a label.
function printable(line: string): string {
  return stripVTControlCharacters(line).replace(/\t/g, " ").replace(CONTROL_CHAR, "").trim();
}

function partLabel(text: string): string {
  const first = text.split("\n").map(printable).find((line) => line) ?? "(no visible text)";
  // Cut between whole characters, so an emoji is never split.
  const chars = Array.from(graphemes.segment(first), (part) => part.segment);
  return chars.length > LABEL_CHARS ? `${chars.slice(0, LABEL_CHARS - 1).join("")}…` : first;
}

const TOGGLE_ROWS: Record<TakeOver, { label: string; detail: string }> = {
  off: { label: "Use this picker for /copy", detail: "replaces Pi's input editor to catch /copy" },
  on: { label: "Always copy full response", detail: "hand /copy back to Pi (undo with /cp)" },
  displaced: { label: "Always copy full response", detail: "another editor is active; /copy may be Pi's" },
};

/** "Full response", one row per quote or code block, then the toggle. */
export function buildRows(message: string, takeOver: TakeOver): Row[] {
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
  return [full, ...parts, { kind: "toggle", ...TOGGLE_ROWS[takeOver] }];
}

/** A missing or broken settings file means off, so a bad file never breaks /cp. */
export function readTakeOver(path: string): boolean {
  try {
    return JSON.parse(readFileSync(path, "utf8"))?.takeOverCopy === true;
  } catch {
    return false;
  }
}

export function writeTakeOver(path: string, value: boolean): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ takeOverCopy: value }, null, 2)}\n`);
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

/** Save a choice under `parentDir`, readable by the current user only, and return its path. */
export function writeChoice(choice: Choice, parentDir: string, now: Date = new Date()): string {
  const dir = mkdtempSync(join(parentDir, "pi-copy-"));
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const path = join(dir, `${stamp}.${choice.kind === "code" ? "txt" : "md"}`);
  const text = choice.text.endsWith("\n") ? choice.text : `${choice.text}\n`;
  writeFileSync(path, text, { mode: 0o600, flag: "wx" });
  return path;
}

/** Offer the last assistant message in the picker, then act on the pick. */
export async function copyFromLast(
  entries: readonly SessionEntry[],
  deps: CopyDeps,
  command: "cp" | "copy",
): Promise<void> {
  const message = lastAssistantText(entries);
  if (!message) {
    deps.notify("No agent messages to copy yet.", "error");
    return;
  }

  const takeOver = deps.getTakeOver();
  const rows = buildRows(message, takeOver);
  // /copy with nothing to pick just copies. /cp still opens, so the toggle stays reachable.
  if (rows.length === 2 && command === "copy") {
    await deps.copy(message);
    deps.notify(`No quotes or code blocks; copied the full response (${rows[0].detail}).`, "info");
    return;
  }

  const picked = await deps.pick(rows);
  if (!picked) return;

  if (picked.action === "toggle") {
    deps.setTakeOver(takeOver === "off");
    return;
  }
  const { choice } = picked;
  if (picked.action === "write") {
    deps.notify(`Wrote ${deps.write(choice)}`, "info");
    return;
  }
  await deps.copy(choice.text);
  deps.notify(`Copied to clipboard: ${choice.label} (${choice.detail})`, "info");
}
