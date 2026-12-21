import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  buildChoices,
  copyFromLast,
  extractParts,
  interceptCopy,
  lastAssistantText,
  readTakeOver,
  writeTakeOver,
  writeChoice,
  type Choice,
  type Picked,
  type TakeOver,
} from "../parts.ts";

// A typical reply: some prose around a message meant to be copied on its own.
const DINNER_MESSAGE = [
  "Here's a message you can send:",
  "",
  "> Hey! Are you free to grab dinner Friday? I found a new ramen place.",
  ">",
  "> Let me know what time works for you. Thanks!",
  "",
  "**Book a table once they confirm.**",
  "",
  "Anything else?",
].join("\n");

const DINNER_QUOTE =
  "Hey! Are you free to grab dinner Friday? I found a new ramen place.\n\n" +
  "Let me know what time works for you. Thanks!";

const DINNER_LABEL = "Hey! Are you free to grab dinner Friday…";

function assistant(text: string) {
  return { type: "message", message: { role: "assistant", content: [{ type: "text", text }] } };
}

function fakeDeps(pick: (choices: Choice[]) => Picked | undefined, takeOver: TakeOver = "off") {
  const seen = { choices: [] as Choice[], copied: [] as string[], written: [] as Choice[], notes: [] as string[], takeOver };
  const deps = {
    pick: async (choices: Choice[]) => {
      seen.choices = choices;
      return pick(choices);
    },
    copy: async (text: string) => void seen.copied.push(text),
    write: (choice: Choice) => {
      seen.written.push(choice);
      return "/tmp/fake.md";
    },
    getTakeOver: () => seen.takeOver,
    setTakeOver: (value: boolean) => void (seen.takeOver = value ? "on" : "off"),
    notify: (message: string) => void seen.notes.push(message),
  };
  return { deps, seen };
}

test("extracts a multi-paragraph quote without the markers", () => {
  assert.deepEqual(extractParts(DINNER_MESSAGE), [{ kind: "quote", text: DINNER_QUOTE }]);
});

test("extracts code blocks and quotes in order", () => {
  const md = "Run this:\n\n```bash\nls -la\necho hi\n```\n\n> first quote\n\ntext\n\n> second quote";
  assert.deepEqual(extractParts(md), [
    { kind: "code", text: "ls -la\necho hi" },
    { kind: "quote", text: "first quote" },
    { kind: "quote", text: "second quote" },
  ]);
});

test("a > line inside a code block is code, not a quote", () => {
  assert.deepEqual(extractParts("```\n> not a quote\n```"), [{ kind: "code", text: "> not a quote" }]);
});

test("a longer fence can hold a shorter one", () => {
  const md = "````md\n```js\nx\n```\n````";
  assert.deepEqual(extractParts(md), [{ kind: "code", text: "```js\nx\n```" }]);
});

test("an unclosed fence is still offered, and empty parts are dropped", () => {
  assert.deepEqual(extractParts("```\nhalf"), [{ kind: "code", text: "half" }]);
  assert.deepEqual(extractParts(">\n\n```\n```\nplain"), []);
});

test("code keeps its indentation and blank lines exactly", () => {
  const md = "```python\n    return 1\n\nif x:\n\tpass\n```";
  assert.deepEqual(extractParts(md), [{ kind: "code", text: "    return 1\n\nif x:\n\tpass" }]);
});

test("an indented fence loses only the fence's own indentation", () => {
  const md = "1. Run it:\n\n   ```bash\n   ls \\\n     -la\n   ```";
  assert.deepEqual(extractParts(md), [{ kind: "code", text: "ls \\\n  -la" }]);
});

test("a fence closes only on its own character", () => {
  assert.deepEqual(extractParts("```\na\n~~~\nb\n```"), [{ kind: "code", text: "a\n~~~\nb" }]);
  assert.deepEqual(extractParts("~~~\na\n```\nb\n~~~"), [{ kind: "code", text: "a\n```\nb" }]);
});

test("a quote keeps the indentation of its first line", () => {
  assert.deepEqual(extractParts(">\n>   indented\n> next\n>"), [{ kind: "quote", text: "  indented\nnext" }]);
});

test("lastAssistantText skips tool-only and non-assistant entries", () => {
  const entries = [
    assistant("older"),
    assistant("the reply"),
    { type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: "bash" }] } },
    { type: "message", message: { role: "toolResult", content: [{ type: "text", text: "output" }] } },
    { type: "message", message: { role: "user", content: "thanks" } },
  ];
  assert.equal(lastAssistantText(entries), "the reply");
  assert.equal(lastAssistantText([]), undefined);
});

test("buildChoices lists the full response first, with sizes", () => {
  const choices = buildChoices(DINNER_MESSAGE, "off");
  assert.equal(choices.length, 3);
  assert.deepEqual(choices[0], {
    kind: "full",
    label: "Full response",
    detail: `${DINNER_MESSAGE.length} chars · 9 lines`,
    text: DINNER_MESSAGE,
  });
  assert.deepEqual(choices[1], {
    kind: "quote",
    label: DINNER_LABEL,
    detail: "quote · 3 lines",
    text: DINNER_QUOTE,
  });
  assert.deepEqual(choices[2], {
    kind: "toggle",
    label: "Use this picker for /copy",
    detail: "replaces Pi's input editor to catch /copy",
    text: "",
  });
});

test("buildChoices offers to hand /copy back when the takeover is on", () => {
  assert.deepEqual(buildChoices("just prose", "on").at(-1), {
    kind: "toggle",
    label: "Always copy full response",
    detail: "hand /copy back to Pi (undo with /cp)",
    text: "",
  });
});

test("buildChoices keeps short labels whole and counts a single line", () => {
  const [, code] = buildChoices("```\nls\n```", "off");
  assert.equal(code.label, "ls");
  assert.equal(code.detail, "code · 1 line");
});

test("buildChoices labels a part by its first line with text, without the indentation", () => {
  const [, code] = buildChoices("```\n\n    return 1\n```", "off");
  assert.equal(code.label, "return 1");
  assert.equal(code.text, "\n    return 1");
});

test("writeChoice saves the text in its own folder, .md for prose and .txt for code", () => {
  const parent = mkdtempSync(join(tmpdir(), "copy-part-"));
  const now = new Date("2026-01-02T15:04:05.678Z");
  const [full, code] = buildChoices("```\nls\n```", "off");
  const mdPath = writeChoice(full, parent, now);
  const txtPath = writeChoice(code, parent, now);
  assert.equal(basename(mdPath), "2026-01-02T15-04-05-678Z.md");
  assert.equal(basename(txtPath), "2026-01-02T15-04-05-678Z.txt");
  assert.ok(dirname(mdPath).startsWith(join(parent, "pi-copy-")));
  assert.equal(readFileSync(mdPath, "utf8"), "```\nls\n```\n");
  assert.equal(readFileSync(txtPath, "utf8"), "ls\n");
});

test(
  "writeChoice files are owner-only, and two writes in the same moment do not collide",
  { skip: process.platform === "win32" },
  () => {
    const parent = mkdtempSync(join(tmpdir(), "copy-part-"));
    const now = new Date("2026-01-02T15:04:05.678Z");
    const [, code] = buildChoices("```\nls\n```", "off");
    const first = writeChoice(code, parent, now);
    const second = writeChoice(code, parent, now);
    assert.notEqual(first, second);
    assert.equal(statSync(first).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(first)).mode & 0o777, 0o700);
  },
);

test("copyFromLast copies only the picked quote", async () => {
  const { deps, seen } = fakeDeps((choices) => ({ action: "copy", choice: choices[1] }));
  await copyFromLast([assistant(DINNER_MESSAGE)], deps);
  assert.deepEqual(seen.copied, [DINNER_QUOTE]);
  assert.deepEqual(seen.notes, [`Copied to clipboard: ${DINNER_LABEL} (quote · 3 lines)`]);
});

test("copyFromLast copies the full response when that row is picked", async () => {
  const { deps, seen } = fakeDeps((choices) => ({ action: "copy", choice: choices[0] }));
  await copyFromLast([assistant(DINNER_MESSAGE)], deps);
  assert.deepEqual(seen.copied, [DINNER_MESSAGE]);
});

test("copyFromLast writes the pick to a file instead of copying on w", async () => {
  const { deps, seen } = fakeDeps((choices) => ({ action: "write", choice: choices[1] }));
  await copyFromLast([assistant(DINNER_MESSAGE)], deps);
  assert.deepEqual(seen.copied, []);
  assert.equal(seen.written[0].text, DINNER_QUOTE);
  assert.deepEqual(seen.notes, ["Wrote /tmp/fake.md"]);
});

test("copyFromLast does nothing when the picker is cancelled", async () => {
  const { deps, seen } = fakeDeps(() => undefined);
  await copyFromLast([assistant(DINNER_MESSAGE)], deps);
  assert.deepEqual(seen.copied, []);
  assert.deepEqual(seen.notes, []);
});

test("copyFromLast skips the picker when there is nothing to pick", async () => {
  const { deps, seen } = fakeDeps(() => assert.fail("picker should not open"));
  await copyFromLast([assistant("just prose")], deps);
  assert.deepEqual(seen.copied, ["just prose"]);
  assert.deepEqual(seen.notes, ["No quotes or code blocks; copied the full response (10 chars · 1 line)."]);
});

test("copyFromLast reports when there is no assistant message", async () => {
  const { deps, seen } = fakeDeps(() => assert.fail("picker should not open"));
  await copyFromLast([], deps);
  assert.deepEqual(seen.copied, []);
  assert.deepEqual(seen.notes, ["No agent messages to copy yet."]);
});

test("copyFromLast with forcePicker opens the picker even with nothing to pick", async () => {
  const { deps, seen } = fakeDeps(() => undefined);
  await copyFromLast([assistant("just prose")], deps, true);
  assert.deepEqual(seen.choices.map((choice) => choice.kind), ["full", "toggle"]);
  assert.deepEqual(seen.copied, []);
});

test("copyFromLast turns the takeover on from the toggle row, and copies nothing", async () => {
  const { deps, seen } = fakeDeps((choices) => ({ action: "toggle", choice: choices.at(-1)! }));
  await copyFromLast([assistant("just prose")], deps, true);
  assert.equal(seen.takeOver, "on");
  assert.deepEqual(seen.copied, []);
});

test("copyFromLast turns the takeover back off from the toggle row", async () => {
  const { deps, seen } = fakeDeps((choices) => ({ action: "toggle", choice: choices.at(-1)! }), "on");
  await copyFromLast([assistant(DINNER_MESSAGE)], deps);
  assert.equal(seen.takeOver, "off");
  assert.deepEqual(seen.copied, []);
});

test("the takeover setting round-trips; missing or broken files mean off", () => {
  const dir = mkdtempSync(join(tmpdir(), "copy-part-"));
  const path = join(dir, "copy-part.json");
  assert.equal(readTakeOver(path), false);
  writeTakeOver(path, true);
  assert.equal(readTakeOver(path), true);
  writeTakeOver(path, false);
  assert.equal(readTakeOver(path), false);
  writeFileSync(path, "{not json");
  assert.equal(readTakeOver(path), false);
});

test("a settings file holding null, or one that cannot be read, means off", () => {
  const dir = mkdtempSync(join(tmpdir(), "copy-part-"));
  const path = join(dir, "copy-part.json");
  writeFileSync(path, "null");
  assert.equal(readTakeOver(path), false);
  assert.equal(readTakeOver(dir), false); // a folder, not a file
});

test("writeTakeOver creates a missing folder and leaves no draft file behind", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "copy-part-")), "not", "there", "yet");
  const path = join(dir, "copy-part.json");
  writeTakeOver(path, true);
  assert.equal(readTakeOver(path), true);
  assert.deepEqual(readdirSync(dir), ["copy-part.json"]);
});

test("a failed save leaves the old setting in place", () => {
  const dir = mkdtempSync(join(tmpdir(), "copy-part-"));
  const blocker = join(dir, "a-file");
  writeFileSync(blocker, "");
  const path = join(blocker, "copy-part.json"); // its folder is a file, so the save must fail
  assert.throws(() => writeTakeOver(path, true));
  assert.equal(existsSync(path), false);
  assert.equal(readTakeOver(path), false);
});

test("interceptCopy sends only an exact /copy to the picker", () => {
  const host: string[] = [];
  let opened = 0;
  const submit = interceptCopy((text) => void host.push(text), () => {
    opened += 1;
    return true;
  });
  for (const text of ["/copy", " /copy ", "/copy that", "/copyx", "copy", "hello"]) submit(text);
  assert.equal(opened, 2);
  assert.deepEqual(host, ["/copy that", "/copyx", "copy", "hello"]);
});

test("interceptCopy leaves /copy to Pi when the picker declines", () => {
  const host: string[] = [];
  interceptCopy((text) => void host.push(text), () => false)("/copy");
  assert.deepEqual(host, ["/copy"]);
});

// Inputs that used to come out wrong.

test("Windows line endings leave no stray carriage returns", () => {
  assert.deepEqual(extractParts("```bash\r\necho hello\r\n```"), [{ kind: "code", text: "echo hello" }]);
  assert.deepEqual(extractParts("> line 1\r\n> line 2\r\n"), [{ kind: "quote", text: "line 1\nline 2" }]);
  assert.deepEqual(extractParts("1. Run:\r\n\r\n   ```\r\n   ls\r\n     -la\r\n   ```\r\n"), [
    { kind: "code", text: "ls\n  -la" },
  ]);
});

test("inline code written with three backticks does not open a code block", () => {
  assert.deepEqual(extractParts("```ls``` lists files\nmore prose"), []);
  assert.deepEqual(extractParts("```foo``` is inline.\n\n> the quote to copy"), [
    { kind: "quote", text: "the quote to copy" },
  ]);
});

test("a fence that opens on a list item line is found, and the prose after it is not code", () => {
  assert.deepEqual(extractParts("- ~~~sh\n  echo ok\n  ~~~\n\nDone."), [{ kind: "code", text: "echo ok" }]);
  assert.deepEqual(extractParts("1. ```bash\n   ls\n   ```\n2. next"), [{ kind: "code", text: "ls" }]);
});

test("a fence indented four or more spaces inside a list is found", () => {
  assert.deepEqual(extractParts("10. Run:\n\n    ~~~sh\n    echo ok\n      nested\n    ~~~"), [
    { kind: "code", text: "echo ok\n  nested" },
  ]);
  assert.deepEqual(extractParts("- a\n  - b\n\n    ```\n    deep\n    ```\n\nafter"), [{ kind: "code", text: "deep" }]);
});

test("a fence line indented well past the opening does not close the block", () => {
  assert.deepEqual(extractParts("```md\n- item\n\n    ```\n    inner\n    ```\n```"), [
    { kind: "code", text: "- item\n\n    ```\n    inner\n    ```" },
  ]);
});

test("a quote runs on into a following line with no marker", () => {
  assert.deepEqual(extractParts("> first line\ncontinued\n\nnot quoted"), [
    { kind: "quote", text: "first line\ncontinued" },
  ]);
});

test("a quote stops at a blank line, a heading, a list item or a rule", () => {
  for (const next of ["", "# Heading", "- item", "2. item", "---"]) {
    assert.deepEqual(extractParts(`> quoted\n${next}\nafter`), [{ kind: "quote", text: "quoted" }], next);
  }
});

test("a code block inside a quote is offered on its own, after the quote", () => {
  assert.deepEqual(extractParts("> Run this:\n> ~~~js\n> x\n> ~~~\nnot part of the quote"), [
    { kind: "quote", text: "Run this:\n~~~js\nx\n~~~" },
    { kind: "code", text: "x" },
  ]);
});

test("a quote inside a quote is offered on its own too", () => {
  assert.deepEqual(extractParts("> outer\n>\n> > inner"), [
    { kind: "quote", text: "outer\n\n> inner" },
    { kind: "quote", text: "inner" },
  ]);
});

test("quotes in separate list items stay separate", () => {
  assert.deepEqual(extractParts("- > first\n  > more\n- > second"), [
    { kind: "quote", text: "first\nmore" },
    { kind: "quote", text: "second" },
  ]);
});

test("a label never carries terminal escape sequences, but the copied text is untouched", () => {
  const quote = "hello\x1b[2Jworld\x1b]0;title\x07 \ttab\x07";
  const [, choice] = buildChoices(`> ${quote}`, "off");
  assert.equal(choice.label, "helloworld  tab");
  assert.equal(choice.text, quote);
});

test("a part with nothing visible still gets a label", () => {
  const [, choice] = buildChoices("```\n\x1b[0m\x07\n```", "off");
  assert.equal(choice.label, "(no visible text)");
});

test("a long label is cut between whole characters", () => {
  const family = "👨‍👩‍👧"; // one character on screen, five code points
  const [, choice] = buildChoices(`> ${"a".repeat(38)}${family}${family}${family}`, "off"); // 41 characters
  assert.equal(choice.label, `${"a".repeat(38)}${family}…`);
});

test("lastAssistantText keeps the first line's indentation", () => {
  assert.equal(lastAssistantText([assistant("\n\n   ```\n   code\n   ```\n\n")]), "   ```\n   code\n   ```");
  assert.deepEqual(extractParts("   ```\n   code\n   ```"), [{ kind: "code", text: "code" }]);
});

test("lastAssistantText does not reach past a finished reply that has no text", () => {
  const finishedEmpty = { type: "message", message: { role: "assistant", stopReason: "stop", content: [] } };
  const toolCall = { type: "message", message: { role: "assistant", stopReason: "toolUse", content: [] } };
  assert.equal(lastAssistantText([assistant("older"), finishedEmpty]), undefined);
  assert.equal(lastAssistantText([assistant("older"), toolCall]), "older");
});

test("buildChoices says so when another extension has displaced the editor", () => {
  assert.deepEqual(buildChoices("just prose", "displaced").at(-1), {
    kind: "toggle",
    label: "Always copy full response",
    detail: "another editor is active; /copy may be Pi's",
    text: "",
  });
});

test("copyFromLast turns a displaced takeover off from the toggle row", async () => {
  const { deps, seen } = fakeDeps((choices) => ({ action: "toggle", choice: choices.at(-1)! }), "displaced");
  await copyFromLast([assistant("just prose")], deps, true);
  assert.equal(seen.takeOver, "off");
});
