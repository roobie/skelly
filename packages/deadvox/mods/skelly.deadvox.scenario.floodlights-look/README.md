---
read_if:
  - you stage or check by eye how a floodlight looks and lights its ground at night
  - you're checking that a lit floodlight draws a group from far and an unpowered one draws none
---

# Floodlights look

Start with `/?start-mod=skelly.deadvox.scenario.floodlights-look#{debug:true}`.

At night, two floodlights face a calm group to the south, at the same distance from both. The western one shares a
grid with a running generator, so it is lit; the eastern one has no source on its grid. The generator's shed stands
north, beyond where the group hears its hum, so only the light draws the group. See `starts.content.ts`.

1. **Look.** The lit floodlight reads as a work light on a stand, its lens toward the group, and lights the ground
   around it. The dark one is the same piece, unlit.
2. **Draw.** The group walks to the lit floodlight, not to the dark one, from well beyond where a household lamp is
   seen. Once there, it gets used to it and strays nearby.
3. **Supply.** Hover the dark floodlight: it is switched on, and its hint says it has no power. Switch the lit one
   off at the piece: it goes dark. A group already on its way keeps walking to where it was, as the rules in
   `packages/deadvox/docs/holdout.md`, "Waves and attention" say.

What a floodlight does not draw, in sunlight or behind a wall, is proved in `packages/deadvox/test/floodlight.test.ts`.
