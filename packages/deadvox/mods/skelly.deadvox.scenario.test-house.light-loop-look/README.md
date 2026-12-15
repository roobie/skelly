---
read_if:
  - you check by eye that point lights look the same after a change to the point-light shader loop
---

# Light-loop look

Open the [fixture](/?start-mod=skelly.deadvox.scenario.test-house.light-loop-look#{debug:true}).

The start fills every point-light slot at night: a lamp in each hand, four lit lamps on the floor and
the ceiling strips of both rooms, so a slot mistake shows as a lamp that lights the wrong surfaces,
the wrong shadow under a lamp, or light through the wall from the other room. Loose furniture and
floor items give several finishes under the same lamps. The kit's maximum skills keep handling from
spreading the held lamps.

Compare against the main branch's build at the same start. Walk through the door into the second room
and back, carrying the lamps, so moving lamps cross a wall and change slots.
