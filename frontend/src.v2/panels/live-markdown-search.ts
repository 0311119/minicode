import { getSearchQuery, openSearchPanel } from "@codemirror/search";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import type { Translate, TranslationKey } from "../i18n";

let resultId = 0;

export type MarkdownSearchLanguage = { current: Translate };
const phraseExtensions = new WeakMap<MarkdownSearchLanguage, Extension>();

export function markdownSearchPhrases(language: MarkdownSearchLanguage) {
  const cached = phraseExtensions.get(language);
  if (cached) return cached;
  const keys: Record<string, TranslationKey> = {
    Find: "查找", Replace: "替换",
    next: "下一个匹配项", previous: "上一个匹配项", all: "选择所有匹配项",
    "match case": "区分大小写", regexp: "正则表达式", "by word": "全词匹配",
    replace: "替换", "replace all": "全部替换", close: "关闭搜索",
    "current match": "当前匹配项", "on line": "所在行",
  };
  const phrases: Record<string, string> = {};
  // EditorView redraws all DOM when the phrases facet changes. Resolve its
  // read-only values through this session's current translator so the facet
  // stays stable while an open panel keeps focus and uncommitted input.
  for (const [phrase, key] of Object.entries(keys)) {
    Object.defineProperty(phrases, phrase, { enumerable: true, get: () => language.current(key) });
  }
  Object.defineProperty(phrases, "replaced $ matches", {
    enumerable: true, get: () => language.current("已替换 {count} 个匹配项", { count: "$" }),
  });
  const extension = EditorState.phrases.of(phrases);
  phraseExtensions.set(language, extension);
  return extension;
}

function localizeSearchPanel(view: EditorView, panel: HTMLElement) {
  // The default SearchPanel only translates in its constructor. Update its
  // existing text nodes after reconfiguration, keeping inputs and focus intact.
  for (const [name, phrase] of [["search", "Find"], ["replace", "Replace"]]) {
    const field = panel.querySelector<HTMLInputElement>(`input[name="${name}"]`), text = view.state.phrase(phrase);
    if (field) {
      if (field.placeholder !== text) field.placeholder = text;
      if (field.getAttribute("aria-label") !== text) field.setAttribute("aria-label", text);
    }
  }
  for (const [name, phrase] of [["next", "next"], ["prev", "previous"], ["select", "all"], ["replace", "replace"], ["replaceAll", "replace all"]]) {
    const button = panel.querySelector<HTMLButtonElement>(`button[name="${name}"]`), text = view.state.phrase(phrase);
    if (button && button.textContent !== text) button.textContent = text;
  }
  for (const [name, phrase] of [["case", "match case"], ["re", "regexp"], ["word", "by word"]]) {
    const text = panel.querySelector<HTMLInputElement>(`input[name="${name}"]`)?.closest("label")?.lastChild;
    if (text?.nodeType === Node.TEXT_NODE && text.textContent !== view.state.phrase(phrase)) text.textContent = view.state.phrase(phrase);
  }
  const close = panel.querySelector<HTMLButtonElement>('button[name="close"]'), closeLabel = view.state.phrase("close");
  if (close && close.getAttribute("aria-label") !== closeLabel) close.setAttribute("aria-label", closeLabel);
}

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
          localizeSearchPanel(this.view, match.panel);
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
