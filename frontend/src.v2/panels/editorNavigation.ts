import { editorPathComparisonKey, normalizeEditorPath } from "../stores/shared-helpers";

export interface EditorLocation { path: string; line: number; column: number }

// Workbench history keys differ from the editor's native word-navigation keys.
export const editorHistoryShortcuts = (platform: string) => platform.startsWith("Mac")
  ? { back: "Ctrl+Minus", forward: "Ctrl+Shift+Minus" }
  : platform.startsWith("Win")
    ? { back: "Alt+ArrowLeft", forward: "Alt+ArrowRight" }
    : { back: "Ctrl+Alt+Minus", forward: "Ctrl+Shift+Minus" };

export class EditorNavigation {
  entries: EditorLocation[] = [];
  index = -1;
  record(location: EditorLocation, explicitJump = false) {
    const current = this.entries[this.index];
    if (current?.path === location.path && current.line === location.line && current.column === location.column) return;
    if (!explicitJump && current?.path === location.path && Math.abs(current.line - location.line) < 10) this.entries[this.index] = location;
    else { this.entries = [...this.entries.slice(0, this.index + 1), location].slice(-100); this.index = this.entries.length - 1; }
  }
  go(delta: number) {
    const next = this.index + delta;
    if (next < 0 || next >= this.entries.length) return null;
    this.index = next;
    return this.entries[next];
  }
  renamePath(oldPath: string, newPath: string, workspaceRoot: string) {
    const source = normalizeEditorPath(oldPath, workspaceRoot);
    const destination = normalizeEditorPath(newPath, workspaceRoot);
    const sourceKey = editorPathComparisonKey(source, workspaceRoot);
    this.entries = this.entries.map(location => {
      const path = normalizeEditorPath(location.path, workspaceRoot);
      const key = editorPathComparisonKey(path, workspaceRoot);
      return key === sourceKey || key.startsWith(`${sourceKey}/`)
        ? { ...location, path: `${destination}${path.slice(source.length)}` }
        : location;
    });
  }
}
