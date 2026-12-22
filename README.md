# pi-copy-part

A [Pi](https://github.com/earendil-works/pi) extension that copies one part of the last response: a quote, a code block, or the whole thing.

Pi's `/copy` copies the whole response. When the reply holds a message to send or a command to run, you end up trimming it by hand. `/cp` lets you pick the part instead.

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
pi install npm:pi-copy-part
```

Or from this repo: `pi install git:github.com/Jetemple/pi-copy-part`. Run `/reload` in any Pi session that is already open.

## Use

Run `/cp` after a response. `↑`/`↓` move, `enter` copies the selected row, `w` writes it to a file and shows the path, `esc` cancels. The list keys follow your Pi keybindings; `w` is fixed.

The rows are the full response, then every blockquote and fenced code block in it, in order. Quotes are copied without the `>` markers and code without its fence lines. A quote or code block nested inside a quote gets its own row.

Files from `w` go in a new folder under your temp directory, readable only by you. Nothing cleans them up.

## `/copy` takeover (opt-in)

`/copy` stays Pi's own command unless you choose the last row, **Use this picker for /copy**. Choose it again, now named **Always copy full response**, to turn it off. The choice is saved in `copy-part.json` in your Pi agent directory.

Pi handles its built-in `/copy` before extensions see the input, and there is no hook for that. Turning this on replaces Pi's input editor with a subclass that catches a submitted `/copy` and passes everything else through. That has costs:

- Swapping the editor starts it fresh. The text you are typing carries over. That session's input history and undo stack do not.
- Only one extension can own the editor. If another one has it (a vim mode, say), this one leaves it alone and tells you.
- `/copy` on a response with no quotes or code blocks copies the whole thing without opening the picker.

Pi's copy shortcut is not changed.

## Limits

- Built and used on Pi 1.10.0 on macOS. Not tried on Linux or Windows.
- Only the most recent response is offered.
- The parser handles the Markdown that responses usually contain, not all of CommonMark. It skips code blocks made only by indenting, HTML blocks and tables.
- The picker does not scroll, so a response with many blocks can run past a short terminal.
- The clipboard and agent directory helpers come from Pi's package exports, which the extension docs do not list, and the takeover depends on how Pi's editor submits input. A Pi release that changes either could break this.

## Development

`npm test` runs the parser and picker tests with nothing installed. It needs a Node that runs TypeScript directly: 22.18 or newer in the 22 line, or 24 and up. The editor swap in `index.ts` needs Pi itself and is not covered.

## License

MIT
