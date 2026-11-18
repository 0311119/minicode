import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useI18n } from "../i18n";
import { fileIcon } from "../lib/file-icons";
import { adjacentNavigationItem, groupNavigationItems, hasNavigationGutter, findNavigationMessage, keyboardNavigationTarget, keepNavigationMarkerVisible, navigationScrollBehavior, type NavigationGroup, type ThreadNavigationItem } from "./thread-navigation";
import "./thread-navigation.css";

interface Props {
  getScrollElement: () => HTMLElement | null;
  items: ThreadNavigationItem[];
  reducedMotion: boolean;
  onBeforeScroll: () => void;
  onRevealItem: (item: ThreadNavigationItem, signal: AbortSignal) => Promise<void>;
  onBookmarkChange?: (item: ThreadNavigationItem, bookmarked: boolean) => void;
}

export function ThreadNavigation(props: Props) {
  const { getScrollElement, items, reducedMotion, onBeforeScroll, onRevealItem } = props;
  const transactionRef = useRef<AbortController | null>(null);
  useEffect(() => () => { transactionRef.current?.abort(); }, []);
  const jump = useCallback(async (item: ThreadNavigationItem, behavior: ScrollBehavior, keyboard = false) => {
    transactionRef.current?.abort();
    const transaction = new AbortController();
    transactionRef.current = transaction;
    const scroll = getScrollElement();
    if (!scroll) return;
    onBeforeScroll();
    let target = findNavigationMessage(scroll, item.id);
    if (!target) {
      if (behavior === "instant" && !item.isLoaded) return;
      await onRevealItem(item, transaction.signal);
      if (transaction.signal.aborted) return;
      target = findNavigationMessage(scroll, item.id);
      if (!keyboard) behavior = "instant";
    }
    if (!target) return;
    onBeforeScroll();
    const location = keyboard ? keyboardNavigationTarget(target) : { measureElement: target, scrollElement: target };
    const scrollIntoView = () => location.scrollElement.scrollIntoView({ block: "start", behavior: navigationScrollBehavior(scroll, location.scrollElement, behavior, reducedMotion) });
    scrollIntoView();
    if (keyboard) {
      window.setTimeout(() => {
        if (transaction.signal.aborted || !scroll.isConnected || !location.measureElement.isConnected || !location.scrollElement.isConnected) return;
        if (Math.abs(location.measureElement.getBoundingClientRect().top - scroll.getBoundingClientRect().top) > 24) scrollIntoView();
      }, 350);
      return;
    }
    const bubble = target.querySelector<HTMLElement>("[data-user-message-bubble], [data-composer-attachment-pill]");
    bubble?.animate?.([
      { backgroundColor: "color-mix(in srgb, var(--text-primary) 14%, transparent)" },
      { backgroundColor: "color-mix(in srgb, var(--text-primary) 14%, transparent)", offset: .35 },
      { backgroundColor: "var(--message-user-bg)" },
    ], { duration: reducedMotion ? 0 : 1400, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
  }, [getScrollElement, onBeforeScroll, onRevealItem, reducedMotion]);
  useEffect(() => {
    const navigate = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !event.altKey || event.shiftKey || event.ctrlKey || event.metaKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
      const scroll = getScrollElement();
      const owner = event.target instanceof Element ? event.target.closest(".message-list-scroll") : null;
      if (!scroll || owner && owner !== scroll) return;
      const item = adjacentNavigationItem(items, scroll, event.key === "ArrowUp" ? "previous" : "next");
      if (!item) return;
      event.preventDefault();
      void jump(item, "smooth", true);
    };
    document.addEventListener("keydown", navigate);
    return () => { document.removeEventListener("keydown", navigate); };
  }, [getScrollElement, items, jump]);
  return items.length >= 4 ? <NavigationRail {...props} onJump={jump} /> : null;
}

function NavigationRail({ getScrollElement, items, reducedMotion, onBookmarkChange, onJump: jump }: Props & { onJump: (item: ThreadNavigationItem, behavior: ScrollBehavior) => Promise<void> }) {
  const { t } = useI18n();
  const tooltipId = useId();
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const [currentIds, setCurrentIds] = useState(() => new Set([items.at(-1)!.id]));
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [scrubId, setScrubId] = useState<string | null>(null);
  const [previewPosition, setPreviewPosition] = useState<{ left: number; top: number } | null>(null);
  const [fade, setFade] = useState({ top: false, bottom: false });
  const listRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const groupRef = useRef<NavigationGroup[]>([]);
  const hoveringRef = useRef(false);
  const pointerRef = useRef<{ id: number; itemId: string; target: HTMLElement } | null>(null);
  const suppressClickRef = useRef(false);
  const clickResetRef = useRef<number | null>(null);
  const itemIdsKey = items.map(item => item.id).join("\0");
  const groups = useMemo(() => {
    groupRef.current = groupNavigationItems(itemIdsKey.split("\0"), groupRef.current);
    return groupRef.current;
  }, [itemIdsKey]);
  const previewItem = items.find(item => item.id === previewId);
  const targetIndex = items.findIndex(item => item.id === (scrubId ?? hoverId));
  const currentId = items.find(item => currentIds.has(item.id))?.id ?? items.at(-1)!.id;

  const updateFade = useCallback(() => {
    const list = listRef.current;
    if (list) setFade({ top: list.scrollTop > 0, bottom: list.scrollTop + list.clientHeight < list.scrollHeight - 1 });
  }, []);
  const keepCurrentVisible = useCallback(() => {
    const list = listRef.current;
    const marker = [...(list?.querySelectorAll<HTMLElement>("[data-thread-user-message-navigation-item-id]") ?? [])]
      .find(node => node.dataset.threadUserMessageNavigationItemId === currentId);
    if (list && marker && !pointerRef.current) keepNavigationMarkerVisible(list, marker);
    updateFade();
  }, [currentId, updateFade]);

  useLayoutEffect(() => {
    const scroll = getScrollElement();
    const content = scroll?.querySelector<HTMLElement>("[data-thread-user-message-navigation-content]");
    if (!scroll || !content) return;
    let frame: number | null = null;
    const position = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        setPortal(hasNavigationGutter(scroll, content) ? scroll.parentElement : null);
      });
    };
    const resize = new ResizeObserver(position);
    resize.observe(scroll);
    resize.observe(content);
    const mutation = new MutationObserver(position);
    mutation.observe(scroll.firstElementChild ?? scroll, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", position);
    position();
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [getScrollElement]);

  useEffect(() => {
    const scroll = getScrollElement();
    if (!scroll || typeof IntersectionObserver === "undefined") return;
    const ids = itemIdsKey.split("\0");
    const allowedIds = new Set(ids);
    const visible = new Set<string>();
    const observed = new Map<HTMLElement, string>();
    const updateCurrent = () => {
      const first = ids.findIndex(id => visible.has(id));
      if (first < 0) return;
      let last = ids.length - 1;
      while (!visible.has(ids[last])) last -= 1;
      const next = new Set(ids.slice(first, last + 1));
      setCurrentIds(current => current.size === next.size && [...current].every(id => next.has(id)) ? current : next);
    };
    const intersection = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = observed.get(entry.target as HTMLElement);
        if (id) entry.isIntersecting ? visible.add(id) : visible.delete(id);
      }
      updateCurrent();
    }, { root: scroll, rootMargin: "-16px 0px 0px 0px" });
    const sync = () => {
      const next = new Set<HTMLElement>();
      for (const row of scroll.querySelectorAll<HTMLElement>("[data-message-id]")) {
        const id = row.dataset.messageId;
        if (!id || !allowedIds.has(id)) continue;
        const turn = row.closest<HTMLElement>(".chat-turn");
        const target = turn && !next.has(turn) ? turn : row;
        next.add(target);
        if (!observed.has(target)) intersection.observe(target);
        observed.set(target, id);
      }
      for (const [node, id] of observed) if (!next.has(node)) {
        visible.delete(id);
        intersection.unobserve(node);
        observed.delete(node);
      }
      updateCurrent();
    };
    const mutation = new MutationObserver(entries => {
      if (entries.some(entry => [...entry.addedNodes, ...entry.removedNodes].some(node => node instanceof HTMLElement
        && (node.matches("[data-message-id]") || node.querySelector("[data-message-id]"))))) sync();
    });
    mutation.observe(scroll, { childList: true, subtree: true });
    sync();
    return () => { mutation.disconnect(); intersection.disconnect(); };
  }, [getScrollElement, itemIdsKey]);

  useLayoutEffect(keepCurrentVisible, [keepCurrentVisible, portal, itemIdsKey]);

  useLayoutEffect(() => {
    if (!previewItem || !portal) { setPreviewPosition(null); return; }
    const position = () => {
      const marker = anchorRef.current;
      const preview = previewRef.current;
      if (!marker || !preview) return;
      const anchor = marker.getBoundingClientRect();
      const list = listRef.current!.getBoundingClientRect();
      if (anchor.bottom < list.top || anchor.top > list.bottom) { setPreviewId(null); return; }
      const width = preview.offsetWidth;
      const height = preview.offsetHeight;
      setPreviewPosition({ left: Math.min(anchor.right, window.innerWidth - width - 8), top: Math.max(8, Math.min(anchor.top + anchor.height / 2 - height / 2, window.innerHeight - height - 8)) });
    };
    const resize = new ResizeObserver(position);
    if (previewRef.current) resize.observe(previewRef.current);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    position();
    return () => { resize.disconnect(); window.removeEventListener("resize", position); window.removeEventListener("scroll", position, true); };
  }, [previewItem, portal]);

  useEffect(() => {
    if (!previewItem) return;
    const outside = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !navRef.current?.contains(event.target) && !previewRef.current?.contains(event.target)) setPreviewId(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (previewRef.current?.contains(document.activeElement)) anchorRef.current?.focus({ preventScroll: true });
      setPreviewId(null);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", escape); };
  }, [previewItem]);

  useEffect(() => () => {
    if (clickResetRef.current !== null) clearTimeout(clickResetRef.current);
  }, []);

  const itemAt = (list: HTMLElement, target: Element | null) => {
    const button = target?.closest<HTMLElement>("[data-thread-user-message-navigation-item-id]");
    const item = button && list.contains(button) ? items.find(item => item.id === button.dataset.threadUserMessageNavigationItemId) : null;
    return button && item ? { button, item } : null;
  };
  const endScrub = (event: PointerEvent<HTMLDivElement>) => {
    const pointer = pointerRef.current;
    if (!pointer || pointer.id !== event.pointerId) return;
    pointerRef.current = null;
    setScrubId(null);
    setHoverId(hoveringRef.current ? pointer.itemId : null);
    if (!hoveringRef.current) setPreviewId(null);
    if (pointer.target.hasPointerCapture?.(event.pointerId)) pointer.target.releasePointerCapture(event.pointerId);
    clickResetRef.current = window.setTimeout(() => { suppressClickRef.current = false; clickResetRef.current = null; }, 0);
  };

  if (!portal) return null;
  return createPortal(<nav ref={navRef} className="thread-navigation-rail" aria-label={t("用户消息")}
    data-reduced-motion={reducedMotion || undefined}
    onPointerLeave={event => {
      if (pointerRef.current || previewRef.current?.contains(event.relatedTarget as Node) || previewRef.current?.contains(document.activeElement)) return;
      setPreviewId(null);
    }}>
    <div ref={listRef} className="thread-navigation-list" data-floating-navigation-rail-list data-thread-user-message-navigation-rail-list
      data-scrubbing={scrubId !== null || undefined} data-fade-top={fade.top || undefined} data-fade-bottom={fade.bottom || undefined}
      onScroll={updateFade}
      onPointerEnter={() => { hoveringRef.current = true; }}
      onPointerLeave={() => { hoveringRef.current = false; setHoverId(null); }}
      onPointerDownCapture={event => {
        if (event.button !== 0) return;
        const selected = itemAt(event.currentTarget, event.target instanceof Element ? event.target : null);
        if (!selected) return;
        suppressClickRef.current = false;
        hoveringRef.current = true;
        pointerRef.current = { id: event.pointerId, itemId: selected.item.id, target: selected.button };
        setScrubId(selected.item.id);
        setPreviewId(selected.item.id);
        selected.button.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={event => {
        const pointer = pointerRef.current;
        if (!pointer || pointer.id !== event.pointerId) return;
        if (event.buttons % 2 === 0) { endScrub(event); return; }
        const bounds = event.currentTarget.getBoundingClientRect();
        const selected = itemAt(event.currentTarget, document.elementFromPoint(bounds.left + bounds.width / 2, Math.max(bounds.top, Math.min(event.clientY, bounds.bottom - 1))));
        if (!selected || selected.item.id === pointer.itemId) return;
        pointerRef.current = { ...pointer, itemId: selected.item.id };
        suppressClickRef.current = true;
        setScrubId(selected.item.id);
        setPreviewId(selected.item.id);
        void jump(selected.item, "instant");
      }}
      onPointerUpCapture={endScrub} onPointerCancelCapture={endScrub} onLostPointerCapture={endScrub}>
      {groups.map(group => <div key={group.key} className="thread-navigation-group" style={{ height: group.itemIds.length * 10 }}>
        {items.slice(group.startIndex, group.startIndex + group.itemIds.length).map((item, index) => {
          const preview = item.id === previewId;
          const distance = Math.abs(group.startIndex + index - targetIndex);
          return <button key={item.id} ref={preview ? anchorRef : undefined} type="button"
            className="thread-navigation-button" data-thread-user-message-navigation-item-id={item.id}
            data-scrub-target={scrubId === item.id || undefined} data-preview-target={hoverId === item.id || undefined}
            aria-current={currentIds.has(item.id) ? "true" : undefined} aria-describedby={preview ? tooltipId : undefined}
            aria-label={item.isBookmarked ? t("跳转到用户消息 {position}，已添加书签", { position: group.startIndex + index + 1 }) : t("跳转到用户消息 {position}", { position: group.startIndex + index + 1 })}
            onPointerEnter={() => { setPreviewId(item.id); setHoverId(item.id); }}
            onFocus={() => { setPreviewId(item.id); }}
            onBlur={event => { if (!navRef.current?.contains(event.relatedTarget as Node) && !previewRef.current?.contains(event.relatedTarget as Node)) setPreviewId(null); }}
            onKeyDown={event => { if (event.key === "ArrowRight" && onBookmarkChange) { event.preventDefault(); previewRef.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus(); } }}
            onClick={() => { if (suppressClickRef.current) { suppressClickRef.current = false; return; } setPreviewId(item.id); void jump(item, "smooth"); }}>
            <span className="thread-navigation-marker" data-bookmarked={item.isBookmarked || undefined}
              data-neighbor-distance={targetIndex >= 0 && distance <= 3 ? distance : undefined} />
          </button>;
        })}
      </div>)}
    </div>
    {previewItem && createPortal(<div ref={previewRef} id={tooltipId} role={onBookmarkChange ? "dialog" : "tooltip"}
      className="thread-navigation-preview" data-thread-user-message-navigation-tooltip-preview
      style={{ left: previewPosition?.left ?? 0, top: previewPosition?.top ?? 0, visibility: previewPosition ? "visible" : "hidden" } as CSSProperties}
      onPointerLeave={event => { if (!navRef.current?.contains(event.relatedTarget as Node) && !previewRef.current?.contains(document.activeElement)) setPreviewId(null); }}>
      <NavigationPreview item={previewItem} onBookmarkChange={onBookmarkChange} />
    </div>, document.body)}
  </nav>, portal);
}

function NavigationPreview({ item, onBookmarkChange }: Pick<Props, "onBookmarkChange"> & { item: ThreadNavigationItem }) {
  const { t } = useI18n();
  const preview = useMemo(() => item.getPreview(), [item]);
  if (item.previewState === "loading") return <div role="status" className="thread-navigation-loading">{t("正在加载预览")}</div>;
  return <>
    <div className="thread-navigation-preview-title">
      <span>{item.previewState === "unavailable" ? t("预览不可用") : item.getLabel() || t("（无内容）")}</span>
      {onBookmarkChange && <button type="button" disabled={item.bookmarkId === null && !item.isBookmarked}
        aria-label={item.isBookmarked ? t("移除书签") : t("为此轮添加书签")} aria-pressed={item.isBookmarked === true}
        onClick={event => { event.stopPropagation(); onBookmarkChange(item, !item.isBookmarked); }}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2.5h6a1 1 0 0 1 1 1v10L8 11l-4 2.5v-10a1 1 0 0 1 1-1Z" fill={item.isBookmarked ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1" /></svg>
      </button>}
    </div>
    {preview.response && <div className="thread-navigation-preview-response">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ img: () => null, a: ({ children }) => <span>{children}</span> }}>{preview.response}</ReactMarkdown>
    </div>}
    {preview.outputs.length > 0 && <div className="thread-navigation-preview-outputs">
      {preview.outputs.slice(0, 2).map((output, index) => <span key={output.type + ":" + (output.label ?? index)}>
        {fileIcon(output.label ?? (output.type === "image" ? "image.png" : "file"), { size: 16 })}
        <span>{output.label?.split(/[\\/]/).at(-1) ?? (output.type === "image" ? t("图片") : t("文件"))}</span>
      </span>)}
      {preview.outputs.length > 2 && <span className="thread-navigation-more">+{preview.outputs.length - 2}</span>}
    </div>}
  </>;
}
