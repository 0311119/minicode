import { getSearchQuery, openSearchPanel } from "@codemirror/search";
import { EditorView, ViewPlugin } from "@codemirror/view";
import type { Translate } from "../i18n";

let resultId = 0;

/** Extend CodeMirror's existing panel without replacing its query, commands or inputs. */
export function markdownSearchFeedback(tr: Translate) {
  return ViewPlugin.fromClass(class {
    private disposed = false;
    private panel: HTMLElement | null = null;
    private searchField: HTMLInputElement | null = null;
    private results: HTMLElement | null = null;

    constructor(readonly view: EditorView) { this.schedule(); }
    update() { this.schedule(); }

    private schedule() {
      this.view.requestMeasure({
        key: this,
        // Panels mount during view updates. The measure phase sees the actual
        // default panel after that update, including a restored search session.
        read: (view) => {
          const panel = view.dom.querySelector<HTMLElement>(".cm-search");
          const field = panel?.querySelector<HTMLInputElement>('input[name="search"]');
          if (!panel || !field) return null;
          const query = getSearchQuery(view.state), selected = view.state.selection.main;
          let total = 0, current = 0;
          if (query.valid) {
            const cursor = query.getCursor(view.state);
            for (let match = cursor.next(); !match.done; match = cursor.next()) {
              total += 1;
              if (match.value.from === selected.from && match.value.to === selected.to) current = total;
            }
          }
          return { panel, field, query, total, current, readOnly: view.state.readOnly };
        },
        write: (match) => {
          if (this.disposed || !match || !match.panel.isConnected) return;
          if (this.panel !== match.panel) {
            this.release();
            this.panel = match.panel;
            this.searchField = match.field;
            const results = this.results = document.createElement("span");
            results.id = `live-md-find-results-${++resultId}`;
            results.className = "live-md-find-results";
            results.setAttribute("role", "status");
            results.setAttribute("aria-live", "polite");
            results.setAttribute("aria-atomic", "true");
            match.field.insertAdjacentElement("afterend", results);
            match.field.setAttribute("aria-describedby", [...new Set([
              ...(match.field.getAttribute("aria-describedby")?.split(/\s+/).filter(Boolean) ?? []), results.id,
            ])].join(" "));
          }
          const noResults = match.query.valid && match.total === 0;
          const label = !match.query.valid ? "" : noResults ? tr("没有匹配项。") : `${match.current || "?"}/${match.total}`;
          if (this.results!.textContent !== label) this.results!.textContent = label;
          this.results!.setAttribute("aria-label", match.total
            ? tr("{active} 个结果，共 {matches} 个结果", { active: match.current || "?", matches: match.total }) : label);
          match.panel.classList.toggle("live-md-search-no-results", noResults);
          for (const name of ["next", "prev", "select"]) {
            const button = match.panel.querySelector<HTMLButtonElement>(`button[name="${name}"]`);
            if (button) button.disabled = match.total === 0;
          }
          for (const name of ["replace", "replaceAll"]) {
            const button = match.panel.querySelector<HTMLButtonElement>(`button[name="${name}"]`);
            if (button) button.disabled = match.readOnly;
          }
        },
      });
    }

    private release() {
      if (this.searchField && this.results) {
        const descriptions = this.searchField.getAttribute("aria-describedby")?.split(/\s+/).filter(id => id && id !== this.results!.id) ?? [];
        if (descriptions.length) this.searchField.setAttribute("aria-describedby", descriptions.join(" "));
        else this.searchField.removeAttribute("aria-describedby");
      }
      this.results?.remove();
      this.panel?.classList.remove("live-md-search-no-results");
      for (const button of this.panel?.querySelectorAll<HTMLButtonElement>('button[name="next"],button[name="prev"],button[name="select"],button[name="replace"],button[name="replaceAll"]') ?? []) button.disabled = false;
      this.panel = null; this.searchField = null; this.results = null;
    }

    destroy() { this.disposed = true; this.release(); }
  });
}

/** Preserve default selection seeding; choose the replacement field only with a query. */
export function openMarkdownReplace(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const { from, to } = view.state.selection.main;
  const singleLineSeed = to > from && to - from <= 100 && view.state.doc.lineAt(from).number === view.state.doc.lineAt(to).number;
  const focusReplace = singleLineSeed || getSearchQuery(view.state).valid;
  openSearchPanel(view);
  const field = view.dom.querySelector<HTMLInputElement>(`.cm-search input[name="${focusReplace ? "replace" : "search"}"]`);
  field?.focus(); field?.select();
  return true;
}
