---
read_if:
  - you review by play driving the tracked fighting vehicle, hatch shut, through its observation prisms
  - you choose between outside prisms and another way for that driver to see the road
---

# Periscope look

Open the [day start](/?start-mod=skelly.deadvox.scenario.prisms-look#{debug:true}), or the
[night start](/?start-mod=skelly.deadvox.scenario.prisms-night-look#{debug:true}). You sit at the wheel of the tracked
fighting vehicle, hatch shut, stopped on a lane.

Keys are the bindings named here, in `packages/mods/skelly.controls/controls.jsonnet`.

1. Look ahead and tap "world.interact" to lean in to the periscope; the prompt says when a tap will. Looking up at the
   hatch, the tap works the hatch instead. Tap again to lean back. The drivable trial has no eyepieces: looking ahead
   stands in for them.
2. Turn the mouse wheel to change to the periscope on either side. The two side ones look outward in this look's data
   alone; their glass is still drawn facing forward.
3. Hold "drive.starter" to start the engine, then drive with "drive.throttle", "drive.brake", "drive.steer-left" and
   "drive.steer-right", without leaning back.

Follow the lane ahead through the gap and the bend to the junction, and stop close to the brick wall beyond it;
`layouts.content.ts` says what stands where.

Judge:

- how far off you first see the lane, and whether that is near enough to steer by;
- whether you can take the gap and the bend through the middle periscope, and what the side ones add;
- whether the picture's size and its dark surround feel like looking through a periscope;
- at night, whether there is anything to steer by.
