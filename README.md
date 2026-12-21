# pi-copy-part

A [Pi](https://github.com/earendil-works/pi) extension that copies one part of the last response: a quote, a code block, or the whole thing.

Pi's built-in `/copy` copies the whole text of the last response. When the reply holds a message you want to send or a command you want to run, you end up trimming it by hand. `/cp` lets you pick the part instead.

```
  Copy response

  ❯ Full response                              206 chars · 11 lines
    Hey! Are you free to grab dinner Friday?   quote · 3 lines
    ls -la ~/Downloads                         code · 1 line
    Use this picker for /copy                  replaces Pi's input editor to catch /copy

  ↑/↓ to navigate · w to write to file · enter to copy · esc to cancel
```

## Install

```bash
pi install git:github.com/Jetemple/pi-copy-part
```

Then run `/reload` in any open interactive Pi session once it is idle.

## Use

Run `/cp` after a response. It works in Pi's interactive terminal UI only.

| Key | What it does |
|---|---|
| `↑` / `↓` | Move between rows |
| `enter` | Copy the selected row to the clipboard |
| `w` | Write the selected row to a file and show its path |
| `esc` | Cancel |

These are Pi's default keys for lists. If you have rebound them, the picker follows your bindings. `w` is fixed.

The rows are the full response, then the blockquotes and fenced code blocks found in it, in order, then one settings row (see below). On the settings row, `enter` changes the setting and `w` does nothing.

Quotes are copied without the `>` markers. Code is copied without the fence lines, with its own indentation kept.

Files from `w` go in a new folder under your system temp directory. On macOS and Linux the folder and file are created readable only by you. Nothing deletes them afterwards.

### What counts as a part

The parser covers the Markdown that responses usually contain, not all of it:

- Fenced code blocks with backticks or tildes, including ones inside list items. The fence's own indentation is removed from the code.
- Blockquotes, including ones inside list items, and lines that run on from a quote without a `>`.
- A code block or quote inside a quote is listed on its own, right after the quote that holds it.
- Windows line endings are normalized in parts. The full response is copied as Pi stored it.

Not recognized: code blocks made only by indenting four spaces, HTML blocks, and tables. A fence that is never closed is offered up to the end of the response.

## Make `/copy` open the picker (optional)

Out of the box, `/copy` is still Pi's own command. To have it open the picker, choose the last row, **Use this picker for /copy**. The picker only opens once the session has a response with text in it.

Read this before you turn it on:

- Pi runs its built-in `/copy` before extensions see the input. This extension gets in front of it by replacing Pi's input editor with a subclass that catches a submitted `/copy` and passes everything else through.
- Swapping the editor, in either direction, starts it fresh. Pi carries over the text you are typing, but not the input history or undo stack built up in that session.
- If another extension has already replaced the editor (a vim-mode extension, for example), this one leaves it alone, tells you, and `/copy` stays whatever that editor makes of it.
- If another extension replaces the editor after this one, `/copy` is theirs again. The last row then says so.
- With the takeover on, `/copy` on a response that has no quotes or code blocks copies the full response straight away, with no picker.
- Pi's own copy shortcut (`Ctrl+X` by default) is not changed.

To turn it off, open the picker and choose the last row, now named **Always copy full response**. `/cp` keeps working either way.

The choice is saved in `copy-part.json` in your Pi agent directory (`~/.pi/agent` by default):

```json
{ "takeOverCopy": true }
```

A missing or unreadable file counts as off.

## Limits

- Developed against Pi 1.10.0 on macOS. Not yet tried on Linux or Windows. Clipboard access goes through Pi's own helper, so it should behave the way Pi's `/copy` does there.
- The picker does not scroll. It adds five lines around the rows, so a response with many blocks can run off a short terminal.
- Row alignment assumes one column per character, so labels with emoji or CJK text can sit a little off.
- Only the most recent response is offered, chosen the way `/copy` chooses it.
- The clipboard and agent directory helpers come from Pi's package exports, which Pi's extension docs do not list. The `/copy` takeover also depends on how Pi's editor submits input. A Pi release that changes either could break this extension.

## Development

The tests cover the parsing, settings and picker logic and need nothing installed. They run on Node 22.18 or newer in the 22 line, or Node 24 and up, which execute TypeScript directly:

```bash
npm test
```

The editor takeover in `index.ts` needs Pi's own packages and is not covered by these tests.

## License

MIT
