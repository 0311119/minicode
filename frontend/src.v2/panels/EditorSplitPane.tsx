import type { ComponentType } from "react";
import type { EditorProps as MonacoEditorProps } from "@monaco-editor/react";
import { RefreshCcw, X } from "../lib/icons";
import { useI18n } from "../i18n";
import { basename } from "../lib/workspace-display";
import { editorPathsEqual } from "../stores/shared-helpers";
import type { EditorTab } from "../stores/types";
import type { WorkbenchPreferences } from "../lib/workbench-preferences";
import { isPreviewableMediaPath } from "../lib/media-types";
import { editorModelUri } from "./monacoLanguageServices";
import { guessEditorLanguage } from "./editorLanguages";
import { codeFontFamily } from "../lib/theme-fonts";
import { miniCodeCodeEditingOptions } from "./monacoEditorFeatures";

type PreparedMonacoProps = MonacoEditorProps & { fileLoading: boolean };

interface EditorSplitPaneProps {
  tabs: readonly EditorTab[];
  secondaryTab: EditorTab;
  editable: boolean;
  workingDirectory: string;
  primaryPath: string | null;
  active: boolean;
  monacoTheme: string;
  codeFontSize: number;
  preferences: WorkbenchPreferences;
  wordWrap: boolean;
  minimap: boolean;
  reducedMotion: boolean;
  MonacoEditorComponent: ComponentType<PreparedMonacoProps>;
  onSelectPath: (path: string) => void;
  onFocus: () => void;
  onSwap: () => void;
  onClose: () => void;
  onChangeContent: (path: string, content: string) => void;
  onSaveTab: (tab: EditorTab) => void;
}

export function EditorSplitPane({
  tabs,
  secondaryTab,
  editable,
  workingDirectory,
  primaryPath,
  active,
  monacoTheme,
  codeFontSize,
  preferences,
  wordWrap,
  minimap,
  reducedMotion,
  MonacoEditorComponent,
  onSelectPath,
  onFocus,
  onSwap,
  onClose,
  onChangeContent,
  onSaveTab,
}: EditorSplitPaneProps) {
  const { t: tr } = useI18n();
  const sameAsPrimary = Boolean(primaryPath && editorPathsEqual(secondaryTab.path, primaryPath, workingDirectory));
  const baseUri = editorModelUri(secondaryTab.path, workingDirectory);
  const splitModelUri = sameAsPrimary ? `${baseUri}#split` : baseUri;
  const language = secondaryTab.language ?? guessEditorLanguage(secondaryTab.path);
  const supportedText = !secondaryTab.loading
    && !secondaryTab.error
    && !secondaryTab.largeFile
    && !isPreviewableMediaPath(secondaryTab.path)
    && editable;

  return (
    <section
      className="mc-editor-split-secondary"
      aria-label={tr("拆分编辑器")}
      data-active-group={active ? "true" : undefined}
      onMouseDown={onFocus}
      onKeyDownCapture={(event) => {
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s") {
          event.preventDefault();
          event.stopPropagation();
          onSaveTab(secondaryTab);
        }
      }}
    >
      <div className="mc-editor-split-header">
        <select
          className="mc-editor-split-select"
          aria-label={tr("选择拆分编辑器文件")}
          value={secondaryTab.path}
          onChange={(event) => onSelectPath(event.target.value)}
        >
          {tabs.map((tab) => {
            const tabDirty = !tab.readOnly && tab.content !== tab.original;
            return (
              <option key={tab.id} value={tab.path}>
                {tabDirty ? `• ${basename(tab.path)}` : basename(tab.path)}
              </option>
            );
          })}
        </select>
        <div className="mc-editor-split-controls">
          <button
            type="button"
            className="mc-editor-split-action"
            aria-label={tr("交换左右分栏")}
            title={tr("交换左右分栏")}
            onClick={onSwap}
          >
            <RefreshCcw size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="mc-editor-split-action"
            aria-label={tr("关闭拆分编辑器")}
            title={tr("关闭拆分编辑器")}
            onClick={onClose}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="mc-editor-split-body">
        {secondaryTab.loading ? (
          <div className="h-full grid place-items-center text-sm" style={{ color: "var(--text-muted)" }}>
            {tr("正在加载文件...")}
          </div>
        ) : secondaryTab.error ? (
          <div className="h-full grid place-items-center p-4 text-center text-sm" style={{ color: "var(--state-danger)" }}>
            {secondaryTab.error}
          </div>
        ) : !supportedText ? (
          <div className="h-full grid place-items-center p-4 text-center text-sm" style={{ color: "var(--text-muted)" }}>
            {tr("该文件类型暂不支持在拆分栏中预览")}
          </div>
        ) : (
          <MonacoEditorComponent
            key={splitModelUri}
            fileLoading={secondaryTab.loading}
            height="100%"
            language={language}
            theme={monacoTheme}
            path={splitModelUri}
            value={secondaryTab.content}
            onChange={(value) => onChangeContent(secondaryTab.path, value ?? "")}
            options={{
              ...miniCodeCodeEditingOptions,
              automaticLayout: true,
              readOnly: Boolean(secondaryTab.readOnly),
              fontFamily: codeFontFamily(),
              fontSize: codeFontSize,
              lineHeight: Math.round(codeFontSize * (preferences.lineHeightRatio || 1.8)),
              minimap: { enabled: minimap },
              scrollBeyondLastLine: preferences.scrollBeyondLastLine,
              rulers: preferences.rulers,
              columnSelection: preferences.columnSelection,
              wordWrap: wordWrap ? "on" : "off",
              fontLigatures: preferences.fontLigatures,
              tabSize: preferences.tabSize,
              insertSpaces: preferences.insertSpaces,
              detectIndentation: preferences.detectIndentation,
              linkedEditing: preferences.linkedEditing,
              lineNumbers: preferences.lineNumbers ? "on" : "off",
              cursorBlinking: reducedMotion ? "solid" : "smooth",
              renderWhitespace: preferences.renderWhitespace,
              smoothScrolling: !reducedMotion,
              overviewRulerBorder: false,
            }}
          />
        )}
      </div>
    </section>
  );
}
