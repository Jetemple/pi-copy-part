/**
 * A "Copy response" picker for Pi.
 *
 * /cp lists the full response, then each blockquote and fenced code block in
 * the last assistant message. Enter copies the selected row, w writes it to a
 * file, esc cancels.
 *
 * /copy can open the same picker, but only after you opt in from the picker's
 * last row. Pi handles its built-in /copy before extensions see the input, so
 * opting in replaces Pi's input editor with a subclass that catches a submitted
 * "/copy" first. If another extension has already replaced the editor, this one
 * leaves it alone and /copy stays Pi's. Pi's own copy shortcut is not touched.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  copyToClipboard,
  CustomEditor,
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import {
  copyFromLast,
  interceptCopy,
  readTakeOver,
  writeTakeOver,
  writeChoice,
  type Picked,
  type TakeOver,
} from "./parts.ts";
import { createPicker } from "./picker.ts";

type EditorFactory = NonNullable<Parameters<ExtensionContext["ui"]["setEditorComponent"]>[0]>;

const EDITOR_TAKEN =
  "Another extension has replaced Pi's input editor, so /copy stays Pi's built-in. /cp still opens the picker.";

// Looked up on each use: Pi can change the agent dir after modules load.
const settingsPath = () => join(getAgentDir(), "copy-part.json");

/** Pi's editor, except a submitted "/copy" goes to `openPicker` first. */
export class CopyEditor extends CustomEditor {
  /** Returns true if it took the command; false leaves "/copy" to Pi. */
  openPicker: () => boolean = () => false;
  private wrapping = false;

  handleInput(data: string): void {
    // Pi's editor calls handleInput again from inside itself for what follows
    // a paste. The wrapper below is already on then, so pass straight through.
    if (this.wrapping) {
      super.handleInput(data);
      return;
    }
    // Pi sets onSubmit after it builds the editor, so the wrapper goes on per
    // keystroke. A submit always happens inside this call, never later.
    const hostSubmit = this.onSubmit;
    this.onSubmit = interceptCopy(hostSubmit, this.openPicker);
    this.wrapping = true;
    try {
      super.handleInput(data);
    } finally {
      this.onSubmit = hostSubmit;
      this.wrapping = false;
    }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function (pi: ExtensionAPI) {
  // The editor factory this extension installed, if any.
  let installedFactory: EditorFactory | undefined;

  /** True when an editor from another extension is in place. */
  function editorTaken(ctx: ExtensionContext): boolean {
    const current = ctx.ui.getEditorComponent();
    return current !== undefined && current !== installedFactory;
  }

  /** Whether /copy opens the picker in this session. */
  function takeOverState(ctx: ExtensionContext): TakeOver {
    if (!readTakeOver(settingsPath()) || ctx.ui.getEditorComponent() === undefined) return "off";
    return editorTaken(ctx) ? "displaced" : "on";
  }

  /** Put the /copy-catching editor in place. Returns false if another extension's editor is there. */
  function installEditor(ctx: ExtensionContext): boolean {
    if (editorTaken(ctx)) return false;
    if (ctx.ui.getEditorComponent() !== undefined) return true; // ours, already in place

    installedFactory = (tui, theme, keybindings) => {
      // embedWorkingStatus matches how Pi builds its default editor.
      const editor = new CopyEditor(tui, theme, keybindings, { embedWorkingStatus: true });
      editor.openPicker = () => {
        // Read each time: another Pi session may have turned the takeover off.
        if (!readTakeOver(settingsPath())) return false;
        void runPicker(ctx, false);
        return true;
      };
      return editor;
    };
    ctx.ui.setEditorComponent(installedFactory);
    return true;
  }

  /** Give Pi its own editor back, if the one in place is ours. */
  function removeEditor(ctx: ExtensionContext): void {
    if (installedFactory && ctx.ui.getEditorComponent() === installedFactory) ctx.ui.setEditorComponent(undefined);
    installedFactory = undefined;
  }

  /** Turn the /copy takeover on or off, save the choice, and say what happened. */
  function setTakeOver(ctx: ExtensionContext, value: boolean): void {
    if (value && editorTaken(ctx)) {
      ctx.ui.notify(EDITOR_TAKEN, "warning");
      return;
    }
    // Save first: if that fails it throws, and the editor stays as it was.
    writeTakeOver(settingsPath(), value);
    if (value) installEditor(ctx);
    else removeEditor(ctx);
    ctx.ui.notify(
      value ? "/copy now opens this picker. Undo from the last row." : "/copy is Pi's built-in again. /cp still opens this picker.",
      "info",
    );
  }

  async function runPicker(ctx: ExtensionContext, forcePicker: boolean): Promise<void> {
    try {
      await copyFromLast(
        ctx.sessionManager.getBranch(),
        {
          pick: (choices) =>
            ctx.ui.custom<Picked | undefined>(
              (tui, theme, keybindings, done) =>
                createPicker(
                  choices,
                  {
                    theme,
                    keybindings,
                    isKey: (data, key) => matchesKey(data, key as Parameters<typeof matchesKey>[1]),
                    fit: truncateToWidth,
                    requestRender: () => tui.requestRender(),
                  },
                  done,
                ),
              // Lets terminals that show program status mark Pi as waiting on you.
              { blocked: { kind: "question", message: "Copy response" } },
            ),
          copy: copyToClipboard,
          write: (choice) => writeChoice(choice, tmpdir()),
          getTakeOver: () => takeOverState(ctx),
          setTakeOver: (value) => setTakeOver(ctx, value),
          notify: (message, level) => ctx.ui.notify(message, level),
        },
        forcePicker,
      );
    } catch (error) {
      ctx.ui.notify(errorText(error), "error");
    }
  }

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return; // editors and pickers only exist in the terminal UI
    if (!readTakeOver(settingsPath())) return;
    if (!installEditor(ctx)) ctx.ui.notify(EDITOR_TAKEN, "warning");
  });

  pi.registerCommand("cp", {
    description: "Copy the last response, or one quote or code block from it",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        if (ctx.hasUI) ctx.ui.notify("/cp needs Pi's interactive terminal UI.", "warning");
        return;
      }
      await runPicker(ctx, true);
    },
  });
}
