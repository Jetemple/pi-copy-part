import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  copyToClipboard,
  CustomEditor,
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  copyFromLast,
  interceptCopy,
  readTakeOver,
  writeChoice,
  writeTakeOver,
  type CopyDeps,
  type Picked,
  type Row,
  type TakeOver,
} from "./parts.ts";
import { createPicker } from "./picker.ts";

const EDITOR_TAKEN =
  "Another extension has replaced Pi's input editor, so /copy is left to that editor. /cp still opens the picker.";

// Looked up on each use: Pi can change the agent dir after modules load.
const settingsPath = () => join(getAgentDir(), "copy-part.json");

// Pi handles its built-in /copy in the editor's submit handler, before any
// extension command runs. This editor sees the submit first.
class CopyEditor extends CustomEditor {
  openPicker: () => boolean = () => false; // false leaves "/copy" to Pi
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

export default function (pi: ExtensionAPI) {
  // The editor factory this extension installed, if any.
  let installed: ReturnType<ExtensionContext["ui"]["getEditorComponent"]>;

  function editorTaken(ctx: ExtensionContext): boolean {
    const current = ctx.ui.getEditorComponent();
    return current !== undefined && current !== installed;
  }

  function takeOverState(ctx: ExtensionContext): TakeOver {
    if (!readTakeOver(settingsPath()) || ctx.ui.getEditorComponent() === undefined) return "off";
    return editorTaken(ctx) ? "displaced" : "on";
  }

  /** Returns false if another extension's editor is in place. */
  function installEditor(ctx: ExtensionContext): boolean {
    if (editorTaken(ctx)) return false;
    if (ctx.ui.getEditorComponent() !== undefined) return true;

    installed = (tui, theme, keybindings) => {
      // embedWorkingStatus matches how Pi builds its default editor.
      const editor = new CopyEditor(tui, theme, keybindings, { embedWorkingStatus: true });
      editor.openPicker = () => {
        // Read each time: another Pi session may have turned the takeover off.
        if (!readTakeOver(settingsPath())) return false;
        void runPicker(ctx, "copy");
        return true;
      };
      return editor;
    };
    ctx.ui.setEditorComponent(installed);
    return true;
  }

  function removeEditor(ctx: ExtensionContext): void {
    if (installed && ctx.ui.getEditorComponent() === installed) ctx.ui.setEditorComponent(undefined);
    installed = undefined;
  }

  function setTakeOver(ctx: ExtensionContext, value: boolean): void {
    if (value && editorTaken(ctx)) {
      ctx.ui.notify(EDITOR_TAKEN, "warning");
      return;
    }
    // Save first: if that throws, the editor stays as it was.
    writeTakeOver(settingsPath(), value);
    if (value) {
      installEditor(ctx);
      ctx.ui.notify("/copy now opens this picker. Undo from the last row.", "info");
      return;
    }
    const theirs = editorTaken(ctx);
    removeEditor(ctx);
    ctx.ui.notify(
      theirs
        ? "Turned off. /copy is still up to the other extension's editor. /cp opens this picker."
        : "/copy is Pi's built-in again. /cp still opens this picker.",
      "info",
    );
  }

  function pickRow(ctx: ExtensionContext, rows: Row[]): Promise<Picked | undefined> {
    return ctx.ui.custom<Picked | undefined>(
      (tui, theme, keybindings, done) =>
        createPicker(
          rows,
          {
            theme,
            keybindings,
            isWriteKey: (data) => matchesKey(data, "w"),
            width: visibleWidth,
            fit: truncateToWidth,
            requestRender: () => tui.requestRender(),
          },
          done,
        ),
      // Lets terminals that show program status mark Pi as waiting on you.
      { blocked: { kind: "question", message: "Copy response" } },
    );
  }

  async function runPicker(ctx: ExtensionContext, command: "cp" | "copy"): Promise<void> {
    const deps: CopyDeps = {
      pick: (rows) => pickRow(ctx, rows),
      copy: copyToClipboard,
      write: (choice) => writeChoice(choice, tmpdir()),
      getTakeOver: () => takeOverState(ctx),
      setTakeOver: (value) => setTakeOver(ctx, value),
      notify: (message, level) => ctx.ui.notify(message, level),
    };
    try {
      await copyFromLast(ctx.sessionManager.getBranch(), deps, command);
    } catch (error) {
      ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
    }
  }

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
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
      await runPicker(ctx, "cp");
    },
  });
}
