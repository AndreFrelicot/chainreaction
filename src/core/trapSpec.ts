/**
 * Geometry of the mousetrap shared by the physics colliders and the visual model.
 * Local frame: X along the trap length (balls are launched toward +X), Y up, Z across.
 * The bar (bail) pivots around an axis parallel to Z at (PIVOT_X, PIVOT_Y).
 * Cocked angle θ = 0: bar lies along -X. Fired: bar swings over the pivot toward +X.
 */
export const TRAP = {
  baseLength: 0.096,
  baseWidth: 0.046,
  baseHeight: 0.0095,
  pivotX: 0.0,
  pivotY: 0.0095 + 0.0035,
  barLength: 0.044,
  barWidth: 0.04,
  wireRadius: 0.0011,
  /** Distance of the ball cups from the pivot, along the bar. */
  cupDist: 0.034,
  /** Lateral offset of the two cups (± Z). */
  cupZ: 0.026,
  /** Height of the cup ring above the bar plane. */
  cupHeight: 0.0055,
  /** The concave cup is approximated by three small spheres on a ring (physics). */
  cupSphereRadius: 0.004,
  cupRingRadius: 0.012,
  triggerX0: 0.006,
  triggerX1: 0.046,
  triggerHalfZ: 0.019,
  triggerThickness: 0.0015,
} as const;

/** Height of a resting ball center above the cup ring plane. */
export function ballSeatHeight(ballRadius: number): number {
  const r = ballRadius + TRAP.cupSphereRadius;
  return Math.sqrt(Math.max(1e-8, r * r - TRAP.cupRingRadius * TRAP.cupRingRadius));
}

/** Cup slot used by ball k of a trap holding `count` balls. */
export function slotForBall(count: number, k: number): number {
  return count === 1 ? 1 : k;
}

/** Local (trap frame, bar cocked) position of the resting ball in slot 0 or 1. */
export function restingBallLocal(slot: number, ballRadius: number): [number, number, number] {
  return [
    TRAP.pivotX - TRAP.cupDist,
    TRAP.pivotY + TRAP.cupHeight + ballSeatHeight(ballRadius),
    slot === 0 ? -TRAP.cupZ : TRAP.cupZ,
  ];
}

/**
 * Final bar angle: the bar stops when its lowest point (the cup underside once flipped)
 * touches the wooden base. Computed so the visual cups never sink into the base.
 */
export function finalBarAngle(): number {
  const lowestBelowBar = TRAP.cupHeight + TRAP.cupSphereRadius + 0.0005;
  const clearance = TRAP.pivotY - TRAP.baseHeight;
  // Point at distance d along the bar and height h above it, rotated by θ about the pivot:
  // y = pivotY + d*sin(θ) * (-1)… evaluate numerically.
  for (let deg = 180; deg > 90; deg -= 0.25) {
    const th = (deg * Math.PI) / 180;
    // Bar points along -X at θ=0; rotation about +Z by -θ.
    // Local point (−d, h) → y = d*sin(θ)·… (see barPointY)
    const y1 = barPointY(TRAP.cupDist + TRAP.cupRingRadius + TRAP.cupSphereRadius, lowestBelowBar, th);
    const y2 = barPointY(TRAP.cupDist - TRAP.cupRingRadius - TRAP.cupSphereRadius, lowestBelowBar, th);
    if (Math.min(y1, y2) >= -clearance) return th;
  }
  return Math.PI * 0.75;
}

/** Height (relative to pivot) of a bar-local point at distance d along the bar, h above it, at angle θ. */
export function barPointY(d: number, h: number, theta: number): number {
  // local point p = (-d, h). Rotation about Z by φ = -θ: y' = x sinφ + y cosφ = -d·sin(-θ) + h cos(-θ)
  return d * Math.sin(theta) + h * Math.cos(theta);
}

/** Wall indices used by collision events. */
export const WALL_NAMES = ["north", "south", "west", "east", "top"] as const;
