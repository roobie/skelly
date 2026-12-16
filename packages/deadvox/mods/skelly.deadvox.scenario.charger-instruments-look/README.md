---
read_if:
  - you review the battery charger's dial, switch, START button, CHARGE lamp or flex
  - you stage chargers that already hold a job, an unwired building or a storage battery that already holds energy
  - you check that a charger's state can be read without opening it
---

# Charger instruments look

Open the [daylight start](/?start-mod=skelly.deadvox.scenario.charger-instruments-look#{debug:true}) or the
[midnight start](/?start-mod=skelly.deadvox.scenario.charger-instruments-dark-look#{debug:true}), which shares its
world and differs only in the hour.

Use the HUD toggle for an unobstructed view. Look down at each charger: the cell lies in its cradle, the E to F dial
shows how full it is, the rocker is marked O and I, and START and the CHARGE lamp sit beside it. The row beside the
plant holds, from the player's left: a charger charging, one loaded but idle, an empty one, and one that holds a job
but is switched off. A charger already charging has no cell to put in or Start to press: the job began with the
piece. Judge the following by eye.

1. The lit CHARGE lamp is a small red lens with a faint glow, not a floodlight; at midnight it is the only light on
   the charger that is lit. The idle, empty and switched-off chargers' lamps are dark.
2. The dial needle sits where the cell's charge is, and it moves while a charge runs.
3. Aim at the rocker and use it: the charger switches off and on without opening it. Aim at START and use it: an
   idle loaded charger starts, START sits in, and use again stops the job. START pops out when the cell is full.
4. The flex runs from the charger to the wall while it is wired in. The yard to the side of the plant has no wiring:
   its charger holds a job, its lamp is dark and its flex lies slack with the plug on the floor beside it.
5. The storage pad further along has no generator. Its battery was found holding energy, so its charger runs and its
   lamp is lit.
6. Open a charger: the panel's switch and Start still work, and a loaded cell covers the rocker, which then cannot be
   aimed at.

Geometry and calibration belong in `packages/mods/skelly.household-electrical/charger-instruments.libsonnet`, so a
revision of the look needs no renderer change. The plant's own gauges are judged in
`packages/deadvox/mods/skelly.deadvox.scenario.test-house.plant-instruments-look/README.md`.
