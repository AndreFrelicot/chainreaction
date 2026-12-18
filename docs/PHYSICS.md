# Physics model and approximations

All values are SI. Defaults are the "Realistic" preset (`src/core/settings.ts`).

## Bodies

| Object | Model | Defaults |
|---|---|---|
| Ball | Havok dynamic sphere, thin-instanced | r = 20 mm, m = 2.7 g, restitution 0.90, friction 0.35, linear damping 0.01, angular damping 0.35 |
| Trap base | rigid body 96 × 46 × 9.5 mm (own solver, see *Trap base dynamics*); Havok sees a kinematic box while it moves, a static one at rest | m = 30 g (range 22–45 g), wood: friction 0.45, restitution 0.70 against balls |
| Trigger plate | box 40 × 38 × 1.5 mm on top of the base (+X half), part of the base body | metal: friction 0.25, restitution 0.75 |
| Bar | container of thin boxes (U-shaped wire frame) + 2 cradles | kinematic (ANIMATED) while swinging, static otherwise |
| Cradle | 3 small spheres (r = 4 mm) on a 12 mm ring, symmetric about the bar axis | holds a resting ball in a concave seat |
| Table | static box, top at y = 0 | laminate: friction 0.30, restitution 0.85 (other floor materials selectable) |
| Enclosure | 4 walls + optional ceiling (static boxes, collisions can be disabled) | restitution 0.80 |

Each family of bodies has its own collision group (ball, base, trigger, bar, environment), used to
identify contacts and to select which pairs report collision events.

## Trap mechanism

Each trap is a state machine `DISABLED → READY → ACTIVATED → MOVING → SETTLED`.

1. **Trigger.** During a step, every ball–trigger contact reports the ball's normal impact speed
   (estimated from its position history before the contact). If it exceeds
   `sensitivity × trap sensitivity multiplier` (default 0.35 m/s), the trap becomes ACTIVATED.
   With the "Base hits trigger" option, impacts on the wooden base count too (off by default).
2. **Delay.** After `triggerDelay` (default 4 ms, the catch releasing) the trap FIREs: resting balls are released.
3. **Spring.** The bar is driven kinematically by an angular acceleration model of the torsion springs:
   `α = 9000 · intensity · s · (1 − 0.4 θ/π) − 2 ω` [rad/s²], where `s ~ N(1, 0.04)` (seeded, clamped to
   0.85–1.15) gives every trap a slightly different spring. The bar sweeps ~160° in 22–26 ms and stops on the
   base (θ_final keeps the flipped cradles above the base). Because the bar is a kinematic body, Havok
   transfers its velocity to the balls through contacts: launches are physical, not scripted.
4. While any bar is in its fast phase, the launching traps and the connected component of nearby balls step
   at **960 Hz** (4 sub-steps per 240 Hz frame) so the fast bar does not tunnel through balls; on larger
   cascades (> 48 awake balls), those local launch zones run in a small secondary Havok world at 960 Hz
   while the rest of the table steps once at 240 Hz. Typical launch: 4–5 m/s, up to ~0.5 m high.
5. SETTLED traps keep their bar static in the flipped position (or moving rigidly with their base) and can
   never fire again. Once settled, their 9-part bar compound collider is simplified to a single bounding box
   and their 2-part base+trigger container is swapped to a single wood box (the inactive trigger is covered
   by the flipped bar) to eliminate compound narrowphase overhead.

## Trap base dynamics

A trap is not bolted to the table (unless **Traps fixed to table** is on): its base is a free rigid body
(default 30 g, centre of mass 6.5 mm above the table, box inertia) that recoils when the spring fires and
can be pushed by balls and by other traps.

**Why not a Havok dynamic body.** At 240 Hz Havok cannot keep a 30 g, 9.5 mm-thick block at rest with its
real inertia: it creeps and spins on the table whatever the friction and restitution. It became stable only
with ~33× inflated inertia or 8× sub-steps, neither acceptable. The bases are therefore integrated by a
small dedicated solver (`sim/TrapBodies.ts`); Havok sees each base as a kinematic body driven to that pose
(so balls collide with a moving block normally), or as a static one while the base is at rest.

**Solver.** Sequential impulses (4 iterations), speculative contacts (2 mm margin), Baumgarte 0.2,
restitution 0.25 above 0.15 m/s approach, Coulomb friction cone. Contacts are the 8 corners of the box
against the table, the walls and the ceiling, and box corners against the other bases' boxes. The metal
parts also touch the table, the walls and the ceiling, as 20 small spheres matching the model (`HARDWARE` in
`core/trapSpec.ts`): springs and catch arm on the block, end wire, cup arms and cup rims following the bar
angle. A trap thrown upside down or on its side rests on them instead of sinking them into the table. Orientation
is integrated exactly (quaternion exponential). Fast bases step at 960 Hz (4 sub-steps), slow ones at 240 Hz.

**Forces on the base (Newton's third law, nothing scripted):**

- **Spring / bar.** The bar (4 g, centre of mass 30.6 mm from the hinge, I = 4.4 × 10⁻⁶ kg·m²) is
  accelerated by the spring; its change of momentum ΔP and angular momentum ΔL are applied to the base
  as −ΔP at the hinge and a −ΔL couple. The bar's angle law is written relative to the base, and the
  base's own rotation about the hinge is fed back into it, so a recoiling base launches slightly slower.
- **Riders.** A ball seated in a cup pushes the base with the impulse it actually receives
  (m(Δv + g·h)), or with its weight while frozen.
- **Ball impacts.** Contacts between balls and a moving base apply the opposite of the ball's normal
  impulse (measured from its Δv). A ball hitting a resting base (or its held bar) does the same and sets
  the base moving if the impulse exceeds 0.3 mN·s.
- **Other bases.** A moving base that strikes a resting one faster than 5 cm/s wakes it and passes on the
  contact impulse.

**Resting.** A base still for 8 consecutive steps (|v| < 3 mm/s, |ω| < 0.05 rad/s) and whose bar is not
swinging is frozen in place (static in Havok); it wakes when hit as above, or when its own trap fires.
Balls in the cups of a slow-moving base are carried with it; on a fast one they are handed to Havok.

Measured for a single free trap: launch speed 5.12 m/s (5.19 m/s anchored), the base hops ~3 cm,
tilts ~44°, lands ~7 mm behind its start and comes to rest flat after ~0.7 s.

## Air

- **Quadratic drag** on free balls faster than 0.4 m/s: `F = ½ ρ C_d A v²` (ρ = 1.2 kg/m³, C_d = 0.5),
  applied as an impulse, clamped so it can never reverse the velocity within a step.
- **Magnus lift**: `F = ¼ ρ A r (ω × v) · k` (k = magnus coefficient), optional.
- The "Vacuum" preset turns both off.

## Causality bookkeeping (not physics, but derived from it)

- Launcher balls are generation 0. A trap activated by a ball of generation *g* is generation *g + 1*;
  balls launched by that trap inherit generation *g + 1* and the trap as their source.
- A ball struck by a swinging bar takes that trap's lineage. On a ball–ball impact faster than 0.05 m/s,
  the slower ball takes the faster ball's lineage (its motion now comes from that impact).
- A base set moving by a ball, or by another base, takes that cause's lineage. A ball resting in a cup
  that is shaken off by its own base, or knocked by a neighbour's moving base or bar, takes that trap's
  motion lineage.
- `uncausedActivations` counts activations whose ball has no lineage; the tests assert it stays 0.

## Determinism

The simulation is deterministic for identical inputs on the same build and machine (fixed step, seeded
randomness, ordered event processing); the test suite checks it. Floating-point results are not
guaranteed identical across browsers/CPUs.

## Approximations (honest list)

- **Trigger detection is threshold-based** on impact speed, not a simulated catch/latch mechanism.
- **The spring is a torque law**, not a simulated torsion spring; the bar is kinematic, so it is never slowed
  down by the balls it hits (real bars lose a little energy). In the bar's angle law, the base's rotation
  is fed back but the linear acceleration of the hinge is neglected.
- **Base contacts are simplified**: base–base contacts are box corners against boxes (edge–edge contacts
  are missed), and the metal parts (bar, cups, springs) touch the table and the walls but not other bases.
- **Ball impulses on a base are measured from the ball's change of velocity** along the contact normal.
  Havok resolves the contact against a kinematic (infinitely heavy) block, so the ball rebounds as off a
  fixed block and the impulse is about 10 % too large for a 2.7 g ball on a 30 g base (reduced-mass
  factor); momentum given to the base matches what the ball lost.
- **Tiny creep of resting bases is frozen out** (see *Resting*); a base never slides by less than ~3 mm/s.
- **Ball deformation, spin-dependent friction, rolling resistance and celluloid shell vibration** are not
  modeled beyond Havok's rigid-body contact, friction and damping.
- **Resting and settled balls are held inactive** (`ALWAYS_INACTIVE`) to avoid jitter and to keep Havok
  from merging nearby sleeping bodies into one simulation island. Cradled balls start frozen, and free balls
  that come to rest on the floor for 0.25 s are frozen as well. Before each step, any frozen ball is woken
  if a moving ball's swept path during that step or a swinging bar's reach comes within 12 mm of it, or if
  its own trap fires. A woken cradled ball that ends up untouched on its seat is frozen again.
  A frozen ball follows a gently moving base only while it is still cradled in that base's cup; once
  thrown off, it stays where it settled.
- **Contact impact speed** is estimated from the previous step's motion, which is accurate at 240 Hz but
  smooths very short contacts.
- Each trap's **bar collision shape** is a few thin boxes approximating the wire; the visual wire is thinner.
- Balls leaving the enclosure (or the world bounds) are parked and stop being simulated.
- Analytics such as the **reproduction factor R** are educational analogies with neutron chain reactions.

## Realistic ranges

The physics panel flags (in yellow) any parameter outside its realistic range and shows an
"experimental" banner. Presets marked experimental (super bouncy, hair trigger…) are deliberately
unrealistic.
