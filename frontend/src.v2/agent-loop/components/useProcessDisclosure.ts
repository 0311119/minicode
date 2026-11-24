import { useLayoutEffect, useRef, useState } from "react";
import { useAppStore } from "../../stores";

function parseDurationMs(raw: string): number {
  const trimmed = raw.trim();
  const value = Number.parseFloat(trimmed);
  if (!Number.isFinite(value) || value < 0) return 0;
  return trimmed.endsWith("ms") || !trimmed.endsWith("s") ? value : value * 1_000;
}

/** The activity disclosure retains its body through the closing motion. */
export function useProcessDisclosure(expanded: boolean, retainMounted = false) {
  const [mounted, setMounted] = useState(expanded);
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const previousExpanded = useRef(expanded);
  const interrupted = useRef<{ height: number; opacity: number } | null>(null);
  const reducedMotion = useAppStore(state => state.reducedMotion);

  useLayoutEffect(() => {
    if (expanded && !mounted) {
      setMounted(true);
      return;
    }
    // Some activity records have no detail body. Start the transition when
    // React attaches the actual element, including when output arrives later.
    if (!mounted || body === null) return;
    const changed = previousExpanded.current !== expanded;
    previousExpanded.current = expanded;
    const currentFrame = interrupted.current;
    interrupted.current = null;
    body.inert = !expanded;
    if (retainMounted && expanded) {
      body.style.height = "";
      body.style.opacity = "";
    }
    const style = getComputedStyle(body);
    const duration = parseDurationMs(style.getPropertyValue("--duration-base"));
    if (reducedMotion || !changed || typeof body.animate !== "function" || duration <= 0) {
      if (!expanded) {
        if (retainMounted) {
          body.style.height = "0px";
          body.style.opacity = "0";
        } else setMounted(false);
      }
      return;
    }
    const height = body.getBoundingClientRect().height;
    if (retainMounted && !expanded) {
      body.style.height = "0px";
      body.style.opacity = "0";
    }
    const motion = body.animate([
      { height: `${currentFrame?.height ?? (expanded ? 0 : height)}px`, opacity: currentFrame?.opacity ?? (expanded ? 0 : 1) },
      { height: expanded ? `${height}px` : "0px", opacity: expanded ? 1 : 0 },
    ], {
      duration,
      easing: style.getPropertyValue("--easing-enter").trim() || "ease",
      fill: "both",
    });
    motion.onfinish = () => {
      if (expanded || retainMounted) motion.cancel();
      else setMounted(false);
    };
    return () => {
      if (motion.playState === "running" || motion.pending) {
        interrupted.current = { height: body.getBoundingClientRect().height, opacity: Number(getComputedStyle(body).opacity) };
      }
      motion.onfinish = null;
      motion.cancel();
    };
  }, [expanded, mounted, reducedMotion, body, retainMounted]);

  return { mounted, element: setBody };
}
