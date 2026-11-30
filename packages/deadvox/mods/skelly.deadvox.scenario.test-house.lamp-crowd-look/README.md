---
read_if:
  - you compare item lamp shadow performance or crowd shadow shapes
  - you need a shared night fixture for cube-face and capsule-shadow experiments
  - you collect laptop item-shadow redraw costs or inspect capsule artefacts
---

# Lamp-crowd look

Open the [fixture](/?start-mod=skelly.deadvox.scenario.test-house.lamp-crowd-look#{debug:true,radius:64}).

The passive figures keep the comparison free of pursuit and combat. Each station has a dark room
with a broad doorway so the same lamp lights both figures and a nearby interior. The start kit
supplies maximum skills and a lit lamp in each hand; the off-hand lamp is ready to drop.

## Walk

1. Start play and open the performance overlay with F4. Face the doorway at the spawn station:
   its crowd is in front. Leave the flashlight off.
2. Drop the off-hand lamp through the inventory. Inspect the figures' shadows, wall and doorway
   from both sides, then pick the lamp up again before moving to another station.
3. Walk east to the next doorway: its crowd surrounds the observation point. Stand level with
   the original spawn and face north again. Compare the same view with a held and a dropped lamp.
4. Walk east to the last doorway and face north: its crowd is behind the observation point.
   Turn round sharply and inspect the first view of the figures and their shadows.
5. For each comparison, keep position, bearing, lamp placement and scene time the same. Use the
   debug game freeze for still-picture captures. Record separately at each station rather than
   averaging different views together.

## Ceiling-lamp measurement

The authored rooms west of spawn use powered strip lights from the real content. The doorway joins
an occupied room and an empty room whose selected lamps are out of reach of that crowd. The original
outdoor comparison stations remain unchanged.

In the debug panel's lighting group, choose **Measure ceiling-lamp capsules (JSON)** once. The action
visits the fixed poses with fixture capsules off then on and downloads one recording after discarding
each group's warm-up. It turns player item lights and the flashlight off during the run, freezes the
scene and holds the current render scale fixed. Do not move or operate controls until the download.
Position, lights and freeze state are restored afterwards; render scale remains fixed. Keep the same
viewport for the whole run.

The JSON reuses the shadow-redraw ring. Its labelled rows report active fixture slots, active fixture
capsules, frame intervals, map-shadow CPU, capsule selection/upload CPU and the latest asynchronous
whole-frame GPU query. The per-run summary contains median and p95 for each pose and fixture mode;
missing GPU queries remain null, not zero. Adapter, viewport and scale accompany the export so a
software-rendered run cannot be mistaken for laptop evidence. Lamp slots are not a count of lamps
whose contribution reaches a particular pixel; compare the same pose off and on.

See `packages/deadvox/src/debug/fixtureShadowMeasurement.ts`, `fixtureShadowMeasurement`, and
`packages/deadvox/src/debug/shadowRedraws.ts`, `ShadowRedrawRecorder`. The authored run lives in
`starts.jsonnet`, `fixtureShadowMeasurement`.

## Capsule comparison

Use the lighting actions in the debug panel to switch mob lamp shadows between maps and capsules.
Switching that mode recompiles lit materials once; let the hitch finish before recording. The fixture
capsule action changes uniforms only and starts off. Keep it off for the item-lamp comparison, then
measure it separately. Sun and flashlight keep their mapped crowd shadows in either mode.

At each station, compare the same camera pose, lamp placement and game time. Freeze the game for
pictures, not for the moving-lamp cost measurement. Check both a lamp carried close to a figure and
a lamp dropped on the floor. Walk and turn while carrying it, then stand still after dropping it.
The first room also has a figure beside its back wall and a legless crawler: take the lamp inside to
check wall contact, the low body and the absent legs. A machete starts at the spawn point; after
dropping the off-hand lamp, use it to cut a limb or incapacitate a passive figure, then freeze and
compare. Corpses retain mapped shadows; do not mistake a corpse for a downed live mob.

Capsules deliberately lose voxel edges and holes. Look for detached wall blobs, shadows bridging
missing parts, abrupt changes when a different mob becomes nearest, and shadows disappearing from
farther crowd members. A figure skips its own capsules, but can receive another figure's shadow.
Partial carving retains a bone's coarse capsule until none of that bone's cells remain.

### Laptop recording

On the laptop, hold render scale, viewport, weather and camera path fixed. Use the existing shadow
redraw recording export from the debug panel. Record both modes in one run at every station: first
carry and move the lamp, then drop it and stand still. Repeat separately with fixture capsules on.
Do not use this spike's software-rendered GPU timings to decide the laptop trade-off.

In the JSON, group `rows` by `pointLights.mode` and `pointLights.fixtures`. `elapsedRealMs` is the
interval between rendered frames. `pointLights.items` identifies carried and dropped slots and their
positions; compare successive positions to identify motion. The same slot indices address
`pointLights.redraws` and `pointLights.capsules`. `pointLights.redrawCount` separates frames with no
redraw from frames with one; keep multiple-redraw frames separate. Compare distributions of
`pointLights.cpuRealMs` in those groups: the no-redraw group includes bookkeeping, while the
one-redraw group includes bookkeeping plus the cube draw. Match station, lamp placement and motion
before attributing the difference to redraw work. For a clean one-redraw comparison, extinguish the
spare lamp: turning the player also changes the player's shadow in a dropped lamp. A passive,
stationary crowd can leave a dropped map unchanged in either mode; do not count that as a capsule
saving. `pointLights.faces` records faces actually drawn.
`pointLights.gpuFrameRealMs` is the latest completed asynchronous whole-frame query, or null when
unavailable, not the GPU cost of an individual redraw. Exclude compilation and loading frames.

See `packages/presentation/src/render/capsuleShadows.ts`, `CapsuleShadows`;
`packages/deadvox/src/debug/shadowRedraws.ts`, `ShadowRedrawRecorder`; and
`layouts.jsonnet`, `layouts`; `enemies.jsonnet`, `enemies`; `starts.jsonnet`, `starts`.
