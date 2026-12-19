---
read_if:
  - you review the battery charger's dial, switch, START button, CHARGE lamp or flex
  - you stage chargers that already hold a job, an unwired building, a shed or blacked-out plant or a storage battery that already holds energy
  - you check that a charger's state can be read without opening it
---

# Charger instruments look

Open the [daylight start](/?start-mod=skelly.deadvox.scenario.charger-instruments-look#{debug:true}) or the
[midnight start](/?start-mod=skelly.deadvox.scenario.charger-instruments-dark-look#{debug:true}), which shares its
world and differs only in the hour.

The chargers here are the household charger holding a long-life cell, so a charging job still runs when a slow
walkthrough reaches it; a real rechargeable cell fills within minutes and would leave its lamp dark. The two chargers
whose job BR starts or resumes, the idle one and the switched-off one, hold a cell a minute short of full, so the
end of a job can be watched; every other job outlasts the walkthrough.

Use the HUD toggle for an unobstructed view. Look down at each charger: the cell lies in its cradle, the E to F dial
shows how full it is, the rocker is marked O and I, and START and the CHARGE lamp sit beside it. A charger that
already holds a job has no cell to put in or Start to press: the job began with the piece. Judge the following by
eye. Each pad is its own building, so its power is its own; walk along the row from the plant pad to reach them in the
order below.

1. The row beside the running plant holds, from the player's left: a charger charging, one loaded but idle, an empty
   one, one that holds a job but is switched off, and one holding a full cell. Only the first has its CHARGE lamp
   lit: a small red lens with a faint glow, not a floodlight, and at midnight the only light on the charger that
   is lit. The dial needle sits where each cell's charge is, and it moves while the first one charges.
2. Aim at the rocker and use it: the charger switches off and on without opening it. Aim at START and use it: the
   idle loaded charger starts, START sits in, and use again stops the job. The full and the empty charger offer no
   START, and the aim at it opens the charger instead. START pops out when a charging cell fills: within about a
   minute of starting the idle charger, or of switching on the one that holds a job but is off.
3. While a charger is wired in, its flex runs from the charger to the edge of its cell, with the plug seated. The
   yard to the side of the plant has no wiring: its charger holds a job, its lamp is dark and its flex lies slack
   with the plug on the floor beside it.
4. The first plant pad past the yard is a blackout: its generator was never started, so the standing lamp is switched
   on and dark, and the charger's job is set with no power. At midnight the whole pad is dark.
5. The overload pad has a running plant asked for more than it makes and no storage. The needle on the plant's LOAD
   plate rests on the red overload mark, and the charger is shed: its job is set and its lamp is dark.
6. The storage pad has the same plant, but two banks use all it makes and a storage battery was found holding energy.
   Its charger runs, its lamp is lit and so is the standing lamp, because the store carries the little the plant
   cannot. That is the difference from the overload pad: ask more than the plant makes and storage keeps the charger
   running where the overload pad sheds it. The store holds for a whole walkthrough.
7. Open a charger: the panel's switch and Start still work. The cell lies clear of the rocker and START, so both can
   still be aimed at with a cell in the cradle; the rest of the body opens it.

Geometry and calibration belong in `packages/mods/skelly.household-electrical/charger-instruments.libsonnet`, so a
revision of the look needs no renderer change. The plant's own gauges are judged in
`packages/deadvox/mods/skelly.deadvox.scenario.test-house.plant-instruments-look/README.md`.
