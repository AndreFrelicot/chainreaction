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
  /** Visual cup: radius of the bowl's sphere and of its rim (the bowl is sized for a 20 mm ball). */
  cupBowlRadius: 0.0204,
  cupRimRadius: 0.0118,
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

/**
 * Metal parts that can touch the table, the walls or the ceiling, as spheres [x, y, z, radius]
 * matching the visual model (a radius of a wire, or 0 for a point on a thin edge). Without them a
 * trap lying upside down or on its side would sink its hardware into the table.
 * - `base`: fixed on the block (springs around the axle, catch arm), in the trap frame.
 * - `bar`: carried by the bar (end wire, cup arms, cup rims), in the bar frame: origin at the
 *   pivot, bar cocked along −X, turned by the bar angle θ about Z (see barPointY).
 */
export const HARDWARE = (() => {
  const base: number[] = [];
  const bar: number[] = [];
  // Springs coiled around the axle from z = ±6.5 mm to ±19 mm (coil radius + wire).
  for (const z of [-0.019, 0.019]) base.push(TRAP.pivotX, TRAP.pivotY, z, 0.0032 + 0.00065);
  // Straight end of the catch arm and its hooked tip.
  base.push(TRAP.pivotX - TRAP.barLength + 0.002, TRAP.pivotY + 0.0016, 0, 0.00075);
  base.push(TRAP.pivotX - TRAP.barLength - 0.0025, TRAP.pivotY - 0.0004, 0, 0.00075);
  const seat = ballSeatHeight(0.02);
  const rimY =
    TRAP.cupHeight + seat - Math.sqrt(TRAP.cupBowlRadius ** 2 - TRAP.cupRimRadius ** 2) + 0.0004;
  const rimR = TRAP.cupRimRadius + 0.0006;
  for (const s of [-1, 1]) {
    // Corner of the end wire, and the cup arm where it meets the cup post.
    bar.push(-TRAP.barLength, 0, (s * TRAP.barWidth) / 2, TRAP.wireRadius);
    bar.push(-TRAP.cupDist, 0, s * TRAP.cupZ, TRAP.wireRadius * 0.8);
    // Six points around the rim of the cup.
    for (let k = 0; k < 6; k++) {
      const a = (k * Math.PI) / 3;
      bar.push(-TRAP.cupDist + Math.cos(a) * rimR, rimY, s * TRAP.cupZ + Math.sin(a) * rimR, 0);
    }
  }
  // The bar turns about the pivot axis (Z): its parts keep their distance to the pivot.
  let reach = 0;
  for (let k = 0; k < bar.length; k += 4) reach = Math.max(reach, Math.hypot(bar[k]!, bar[k + 1]!, bar[k + 2]!) + bar[k + 3]!);
  for (let k = 0; k < base.length; k += 4)
    reach = Math.max(reach, Math.hypot(base[k]! - TRAP.pivotX, base[k + 1]! - TRAP.pivotY, base[k + 2]!) + base[k + 3]!);
  return { base: Float64Array.from(base), bar: Float64Array.from(bar), reach };
})();

/** Wall indices used by collision events. */
export const WALL_NAMES = ["north", "south", "west", "east", "top"] as const;
