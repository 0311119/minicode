import { useEffect, useRef } from "react";
import { useAppStore } from "../stores";

type Draw = (context: CanvasRenderingContext2D, width: number, height: number, time: number) => void;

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

/** Brand-colored particle motion: "wave" marks live output. */
export default function ParticleCanvas({ variant }: { variant: "wave" }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const reducedMotion = useAppStore(state => state.reducedMotion);
  const theme = useAppStore(state => state.resolvedTheme);

  useEffect(() => {
    const element = canvas.current!;
    const context = element.getContext("2d")!;
    const style = getComputedStyle(element);
    const stops = ["--brand-ember", "--brand-coral", "--brand-iris"].map(name => style.getPropertyValue(name).trim());
    let width = 0, height = 0, frame = 0;
    const paint = (time: number) => {
      context.clearRect(0, 0, width, height);
      drawWave(context, width, height, time);
    };
    const tick = (time: number) => { paint(time); frame = requestAnimationFrame(tick); };
    const sync = () => {
      cancelAnimationFrame(frame);
      if (!reducedMotion && !document.hidden && width > 0 && height > 0) {
        frame = requestAnimationFrame(tick);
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
    };
  }, [variant, reducedMotion, theme]);

  return <canvas ref={canvas} className="mc-particles" data-variant={variant} aria-hidden="true" />;
}
