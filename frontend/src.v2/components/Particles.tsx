import { lazy, Suspense } from "react";

const ParticleCanvas = lazy(() => import("./ParticleCanvas"));

/** Particle wave shown wherever the agent is producing output. */
export const LiveWave = () => <Suspense fallback={null}><ParticleCanvas variant="wave" /></Suspense>;

/** Ambient particle field behind an empty surface. */
export const AmbientField = () => <Suspense fallback={null}><ParticleCanvas variant="field" /></Suspense>;
