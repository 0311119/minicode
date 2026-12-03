import { useEffect, useMemo, useState } from "react";
import { desktop } from "../desktop/runtime";
import { useI18n } from "../i18n";
import { Crosshair, Plus, RotateCcw, SlidersHorizontal, X } from "../lib/icons";

const DESIGN_FIELD_GROUPS = [
  {
    title: "布局",
    fields: [
      { key: "display", label: "display" },
      { key: "padding", label: "padding" },
      { key: "margin", label: "margin" },
      { key: "gap", label: "gap" },
    ],
  },
  {
    title: "尺寸与圆角",
    fields: [
      { key: "width", label: "width" },
      { key: "height", label: "height" },
      { key: "borderRadius", label: "border-radius" },
      { key: "opacity", label: "opacity" },
    ],
  },
  {
    title: "排版与颜色",
    fields: [
      { key: "fontSize", label: "font-size" },
      { key: "fontWeight", label: "font-weight" },
      { key: "color", label: "color" },
      { key: "backgroundColor", label: "background-color" },
    ],
  },
] as const;

const toKebabCss = (prop: string) => prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

export interface BrowserDesignPanelProps {
  conversationId: string;
  tabId: string;
  selector: string;
  onPickElement: () => void;
  onReset?: () => void;
  onAttachCssDiff: (snippet: string) => void;
  onClose: () => void;
}

export function BrowserDesignPanel({
  conversationId,
  tabId,
  selector,
  onPickElement,
  onReset,
  onAttachCssDiff,
  onClose,
}: BrowserDesignPanelProps) {
  const { t } = useI18n();
  const [activeSelector, setActiveSelector] = useState(selector);
  const [selectorInput, setSelectorInput] = useState(selector);
  const [tagInfo, setTagInfo] = useState<{ tagName: string; className: string } | null>(null);
  const [computed, setComputed] = useState<Record<string, string>>({});
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setActiveSelector(selector);
    setSelectorInput(selector);
    setOverrides({});
  }, [selector]);

  useEffect(() => {
    const target = activeSelector.trim();
    if (!target) {
      setTagInfo(null);
      setComputed({});
      setNotFound(false);
      setError("");
      return;
    }
    const api = desktop()?.embeddedBrowser;
    if (!api?.pageCommand) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    void api
      .pageCommand({ id: tabId, conversationId, action: "design-inspect", selector: target })
      .then((res) => {
        if (cancelled) return;
        if (!res?.found) {
          setTagInfo(null);
          setComputed({});
          setNotFound(true);
          return;
        }
        setNotFound(false);
        setTagInfo({ tagName: res.tagName || "", className: res.className || "" });
        setComputed(res.computed || {});
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSelector, conversationId, tabId]);

  const handleStyleChange = (prop: string, value: string) => {
    const target = activeSelector.trim();
    setOverrides((prev) => ({ ...prev, [prop]: value }));
    if (!target) return;
    const api = desktop()?.embeddedBrowser;
    if (!api?.pageCommand) return;
    setError("");
    void api
      .pageCommand({ id: tabId, conversationId, action: "design-apply", selector: target, styles: { [prop]: value } })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  };

  const handleReset = () => {
    const target = activeSelector.trim();
    const api = desktop()?.embeddedBrowser;
    if (!api?.pageCommand) return;
    setError("");
    void api
      .pageCommand({ id: tabId, conversationId, action: "design-reset", ...(target ? { selector: target } : {}) })
      .then(() => {
        setOverrides({});
        onReset?.();
        if (target) {
          return api.pageCommand({ id: tabId, conversationId, action: "design-inspect", selector: target });
        }
        return null;
      })
      .then((res) => {
        if (res?.found) {
          setComputed(res.computed || {});
          setNotFound(false);
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  };

  const dirtyEntries = useMemo(
    () => Object.entries(overrides).filter(([, val]) => val.trim() !== ""),
    [overrides],
  );

  const handleAttachDiff = () => {
    const target = activeSelector.trim() || "element";
    if (dirtyEntries.length === 0) return;
    const declarations = dirtyEntries
      .map(([prop, val]) => `  ${toKebabCss(prop)}: ${val.trim()};`)
      .join("\n");
    onAttachCssDiff(`\`\`\`css\n${target} {\n${declarations}\n}\n\`\`\``);
  };

  return (
    <section className="mc-browser-design-panel" role="region" aria-label={t("样式调优")}>
      <div className="mc-browser-design-header">
        <div className="mc-browser-design-title">
          <SlidersHorizontal size={14} aria-hidden="true" />
          <strong>{t("样式调优")}</strong>
          {tagInfo?.tagName && (
            <code className="mc-browser-design-tag">
              &lt;{tagInfo.tagName}&gt;{tagInfo.className ? `.${tagInfo.className.trim().split(/\s+/).slice(0, 2).join(".")}` : ""}
            </code>
          )}
        </div>
        <div className="mc-browser-design-actions">
          <button type="button" onClick={onPickElement}>
            <Crosshair size={13} aria-hidden="true" />
            <span>{t("重新选点")}</span>
          </button>
          <button type="button" onClick={handleReset} disabled={!activeSelector.trim() && dirtyEntries.length === 0}>
            <RotateCcw size={13} aria-hidden="true" />
            <span>{t("还原样式")}</span>
          </button>
          <button type="button" onClick={handleAttachDiff} disabled={dirtyEntries.length === 0}>
            <Plus size={13} aria-hidden="true" />
            <span>{t("附加 CSS 修改到标注")}</span>
          </button>
          <button type="button" className="mc-browser-design-close" aria-label={t("关闭样式调优")} onClick={onClose}>
            <X size={14} />
          </button>
        </div>
      </div>

      <form
        className="mc-browser-design-selector-row"
        onSubmit={(event) => {
          event.preventDefault();
          setActiveSelector(selectorInput.trim());
          setOverrides({});
        }}
      >
        <input
          type="text"
          value={selectorInput}
          onChange={(event) => setSelectorInput(event.target.value)}
          placeholder={t("输入 CSS 选择器或点击重新选点（例如 .hero-title）")}
          aria-label={t("目标元素选择器")}
          spellCheck={false}
        />
        <button type="submit" disabled={!selectorInput.trim() || loading}>
          {t("读取样式")}
        </button>
      </form>

      {error && <div className="mc-browser-design-status" role="alert">{error}</div>}
      {notFound && !error && (
        <div className="mc-browser-design-status" role="status">{t("未在页面中找到匹配元素，请重新选点或调整选择器")}</div>
      )}

      {!activeSelector.trim() ? (
        <div className="mc-browser-design-empty">{t("请选择页面元素或输入 CSS 选择器以实时调节样式")}</div>
      ) : (
        <div className="mc-browser-design-groups">
          {DESIGN_FIELD_GROUPS.map((group) => (
            <div key={group.title} className="mc-browser-design-group">
              <div className="mc-browser-design-group-title">{t(group.title)}</div>
              <div className="mc-browser-design-grid">
                {group.fields.map((field) => {
                  const currentValue = overrides[field.key] ?? computed[field.key] ?? "";
                  return (
                    <label key={field.key} className="mc-browser-design-field">
                      <span>{field.label}</span>
                      <input
                        type="text"
                        value={currentValue}
                        aria-label={field.label}
                        placeholder={computed[field.key] || ""}
                        spellCheck={false}
                        onChange={(event) => handleStyleChange(field.key, event.target.value)}
                      />
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
