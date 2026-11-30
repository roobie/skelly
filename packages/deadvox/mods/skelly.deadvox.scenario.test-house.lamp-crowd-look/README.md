---
read_if:
  - you inspect item-lamp crowd shadows or capsule artefacts
  - you collect ceiling-lamp capsule costs for the pending fixture adoption decision
---

# Lamp-crowd look

Open the [fixture](/?start-mod=skelly.deadvox.scenario.test-house.lamp-crowd-look#{debug:true,radius:64}).

Passive figures keep the check free of pursuit and combat. The start kit supplies maximum skills,
a lit lamp in each hand and a machete on the ground. The original stations put crowds in front,
around and behind the observation point, with dark interiors for inspecting wall contact.

## Capsule look

Walk east between the stations with the flashlight off. Carry the lamp, then drop it and inspect
from either side of the doorway. The first room has a wall-side figure and a legless crawler.
After dropping the off-hand lamp, use the machete to sever a limb or incapacitate a passive figure;
freeze the game for inspecting still poses. A corpse is not a downed live mob: corpses retain mapped
shadows. Sun and flashlight retain mapped crowd shadows too.

Capsules deliberately lose voxel edges and holes. Look for detached wall blobs, shadows bridging
missing parts, abrupt nearest-mob selection changes and missing shadows from farther crowd members.
A figure skips its own capsules but receives another figure's shadow. Partial carving retains a
bone's coarse capsule until none of that bone's cells remain. The accepted trade-off is in
`packages/deadvox/DESIGN.md`, "Light".

## Ceiling-lamp measurement

The authored rooms northwest of spawn use powered strip lights from the real content. Their doorway
joins an occupied room to an empty room whose selected lamps are out of reach of that crowd. Fixture
capsules stay off by default pending the measurement and adoption decision on #2092.

In the debug panel's lighting group, choose **Measure ceiling-lamp capsules (JSON)** once. The action
visits the fixed poses with fixture capsules off then on and downloads one recording after discarding
each group's warm-up. It turns player item lights and the flashlight off during the run, freezes the
scene and holds the current render scale fixed. Do not move or operate controls until the download.
Position, lights and freeze state are restored afterwards; render scale remains fixed. Keep the same
viewport for the whole run. The separate fixture toggle is for looking, not for manually stepping a run.

The JSON reuses the shadow-redraw ring. Its labelled rows report active fixture slots and capsules,
frame intervals, map-shadow CPU, capsule selection/upload CPU and the latest asynchronous whole-frame
GPU query. The per-run summary contains median and p95 for each pose and fixture mode; missing GPU
queries remain null, not zero. Adapter, viewport and scale accompany the export so a software-rendered
run cannot be mistaken for laptop evidence. Lamp slots are not a count of lamps whose contribution
reaches a particular pixel; compare the same pose off and on. Sequential groups can include load or
thermal variation: judge the empty-room control before attributing a difference to capsules.

See `packages/deadvox/src/debug/fixtureShadowMeasurement.ts`, `fixtureShadowMeasurement`, and
`packages/deadvox/src/debug/shadowRedraws.ts`, `ShadowRedrawRecorder`. Authored poses and sampling live
in `starts.jsonnet`, `fixtureShadowMeasurement`; lamps and crowd live in `templates.jsonnet`,
`ceilingRooms`, and `layouts.jsonnet`, `layouts`.
