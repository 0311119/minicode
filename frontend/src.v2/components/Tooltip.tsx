import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type TipSide = "top" | "bottom";

interface TipProps {
  content: ReactNode;
  side?: TipSide;
  children: ReactNode;
}

type HintGroup = { skipUntil: number; close?: () => void };
const HintContext = createContext<HintGroup | null>(null);

export function TipProvider({ children }: { children: ReactNode }) {
  const group = useRef<HintGroup>({ skipUntil: 0 });
  return <HintContext.Provider value={group.current}>{children}</HintContext.Provider>;
}

export function Tip(props: TipProps) {
  const group = useContext(HintContext);
  return group ? <Hint {...props} group={group} /> : <TipProvider><Tip {...props} /></TipProvider>;
}

function Hint({ content, side = "top", children, group }: TipProps & { group: HintGroup }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const timer = useRef<number>();
  const entered = useRef(false);
  const [open, setOpen] = useState(false);
  const visible = open && content != null;
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    if (group.close === close) {
      group.close = undefined;
      group.skipUntil = performance.now() + 300;
    }
    setOpen(false);
  }, [group]);
  const show = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    group.close?.();
    group.close = close;
    group.skipUntil = Infinity;
    setOpen(true);
  };
  const hover = (event: React.PointerEvent) => {
    if (event.pointerType === "touch" || entered.current) return;
    entered.current = true;
    if (performance.now() < group.skipUntil) show();
    else timer.current = window.setTimeout(show, 150);
  };

  useLayoutEffect(() => () => {
    window.clearTimeout(timer.current);
    if (group.close === close) {
      group.close = undefined;
      group.skipUntil = performance.now() + 300;
    }
  }, [group, close]);

  useLayoutEffect(() => {
    if (!visible) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [visible, close]);

  useLayoutEffect(() => {
    if (!visible) return;
    const place = () => {
      const target = anchor.current!.getBoundingClientRect();
      const hint = bubble.current!.getBoundingClientRect();
      const above = target.top - hint.height - 2;
      const below = target.bottom + 2;
      const preferred = side === "top" ? above : below;
      const alternate = side === "top" ? below : above;
      const top = preferred < 8 || preferred + hint.height > window.innerHeight - 8 ? alternate : preferred;
      setPosition({
        left: Math.max(8, Math.min(target.left + (target.width - hint.width) / 2, window.innerWidth - hint.width - 8)),
        top: Math.max(8, Math.min(top, window.innerHeight - hint.height - 8)),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor.current!);
    observer.observe(bubble.current!);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [visible, content, side]);

  return (
    <span ref={anchor} className="mc-tip"
      onPointerEnter={hover} onPointerMove={hover}
      onPointerLeave={() => { entered.current = false; close(); }}
      onPointerDown={close} onClick={close}
      onFocus={(event) => { if (event.target.matches(":focus-visible")) show(); }} onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close();
      }}>
      {children}
      {visible && createPortal(<span ref={bubble} className="mc-tip-bubble" style={position} aria-hidden="true">
        {content}
      </span>, document.body)}
    </span>
  );
}
