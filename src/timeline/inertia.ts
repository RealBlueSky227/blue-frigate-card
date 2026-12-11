export interface InertiaLimits { maxVelocity: number; maxTravel: number }

export function inertiaLimits(windowSeconds: number): InertiaLimits {
  return {
    maxVelocity: Math.min(Math.max(windowSeconds * 0.55, 30), 600),
    maxTravel: Math.min(Math.max(windowSeconds * 0.08, 8), 180),
  };
}

export function clampTimelineVelocity(velocity: number, windowSeconds: number): number {
  const limit = inertiaLimits(windowSeconds).maxVelocity;
  return Math.max(-limit, Math.min(limit, velocity));
}

export function inertiaFrame(velocity: number, dtSeconds: number): { delta: number; velocity: number } {
  const dt = Math.max(0, Math.min(dtSeconds, 0.05));
  const nextVelocity = velocity * Math.exp(-9 * dt);
  return { delta: nextVelocity * dt, velocity: nextVelocity };
}
