import { useEffect, useRef } from "react";
import { useAppStore } from "../stores";

type Draw = (context: CanvasRenderingContext2D, width: number, height: number, time: number, pointer: { x: number; y: number } | null) => void;

// Stable per-particle pseudo-random values so a resize never reshuffles the field.
const seeded = (index: number, salt: number) => {
  const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453;
  return value - Math.floor(value);
};

/** A ribbon of particles riding two superposed sine waves, tapered at both ends. */
const drawWave: Draw = (context, width, height, time) => {
  const count = Math.max(14, Math.round(width / 2.4));
  for (let layer = 0; layer < 3; layer++) {
    for (let index = 0; index < count; index++) {
      const progress = index / (count - 1);
      const envelope = Math.sin(progress * Math.PI) ** 0.6;
      const phase = time * 0.0034 - progress * 5.4 + layer * 1.7;
      const y = height / 2
        + Math.sin(phase) * height * 0.3 * envelope
        + Math.sin(phase * 1.9 + 1.3) * height * 0.1 * envelope;
      const crest = 0.5 + 0.5 * Math.sin(phase + 0.8);
      context.globalAlpha = (layer ? 0.5 / layer : 1) * (0.25 + 0.75 * crest) * (0.35 + 0.65 * envelope);
      context.beginPath();
      context.arc(1.5 + progress * (width - 3), y, (layer ? 0.6 : 0.8) + 1.3 * crest * envelope, 0, Math.PI * 2);
      context.fill();
    }
  }
};

/** A river of particles that meanders across the whole surface. Most ride close
    to its centerline and a few stray wide; depth sets size, brightness and
    speed, and the pointer parts nearby particles by their depth. */
const drawField: Draw = (context, width, height, time, pointer) => {
  const count = Math.max(260, Math.min(1400, Math.round(width * height / 650)));
  for (let index = 0; index < count; index++) {
    const depth = seeded(index, 3);
    const travel = (seeded(index, 2) + time * 0.000008 * (0.35 + depth)) % 1;
    const offset = (seeded(index, 1) - 0.5) * (0.2 + 1.5 * seeded(index, 4) ** 2) * 0.55;
    let x = (travel * 1.2 - 0.1) * width;
    const along = x / width;
    const centerline = 0.48 + 0.13 * Math.sin(along * 5.2 + time * 0.00016) + 0.05 * Math.sin(along * 11 - time * 0.00023);
    let y = (centerline + offset) * height + Math.sin(travel * 13 + time * 0.0008 + index) * (2 + depth * 4);
    if (pointer) {
      const dx = x - pointer.x, dy = y - pointer.y, distance = Math.hypot(dx, dy);
      if (distance < 220 && distance > 0) {
        const push = (1 - distance / 220) ** 2 * (18 + depth * 46);
        x += dx / distance * push; y += dy / distance * push;
      }
    }
    const core = Math.exp(-(offset ** 2) / 0.012);
    const twinkle = 0.65 + 0.35 * Math.sin(time * 0.0012 + index * 1.9);
    context.globalAlpha = Math.sin(travel * Math.PI) * twinkle * (0.14 + 0.86 * core) * (0.35 + 0.65 * depth);
    context.beginPath();
    context.arc(x, y, 0.6 + depth ** 3 * 2.4, 0, Math.PI * 2);
    context.fill();
  }
};

/** Brand-colored particle motion: "wave" marks live output, "field" is ambient. */
export default function ParticleCanvas({ variant }: { variant: "wave" | "field" }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const reducedMotion = useAppStore(state => state.reducedMotion);
  const theme = useAppStore(state => state.resolvedTheme);

  useEffect(() => {
    const element = canvas.current!;
    const context = element.getContext("2d")!;
    const style = getComputedStyle(element);
    const stops = ["--brand-ember", "--brand-coral", "--brand-iris"].map(name => style.getPropertyValue(name).trim());
    const draw = variant === "wave" ? drawWave : drawField;
    let width = 0, height = 0, frame = 0;
    let pointer: { x: number; y: number } | null = null;
    let pointerTarget: { x: number; y: number } | null = null;
    const paint = (time: number) => {
      // The parting follows the pointer with a short lag instead of snapping to it.
      if (pointerTarget) {
        pointer = pointer
          ? { x: pointer.x + (pointerTarget.x - pointer.x) * 0.12, y: pointer.y + (pointerTarget.y - pointer.y) * 0.12 }
          : pointerTarget;
      }
      context.clearRect(0, 0, width, height);
      draw(context, width, height, time, pointer);
    };
    const track = (event: PointerEvent) => {
      const bounds = element.getBoundingClientRect();
      pointerTarget = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    };
    const tick = (time: number) => { paint(time); frame = requestAnimationFrame(tick); };
    const sync = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", track);
      if (!reducedMotion && !document.hidden && width > 0 && height > 0) {
        frame = requestAnimationFrame(tick);
        if (variant === "field") window.addEventListener("pointermove", track, { passive: true });
      }
    };
    const fit = () => {
      const bounds = element.getBoundingClientRect();
      const ratio = window.devicePixelRatio;
      width = bounds.width; height = bounds.height;
      element.width = Math.round(width * ratio); element.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const gradient = context.createLinearGradient(0, 0, width, 0);
      stops.forEach((stop, index) => gradient.addColorStop(index / (stops.length - 1), stop));
      context.fillStyle = gradient;
      if (reducedMotion && width > 0 && height > 0) paint(0);
      sync();
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    document.addEventListener("visibilitychange", sync);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("pointermove", track);
    };
  }, [variant, reducedMotion, theme]);

  return <canvas ref={canvas} className="mc-particles" data-variant={variant} aria-hidden="true" />;
}
