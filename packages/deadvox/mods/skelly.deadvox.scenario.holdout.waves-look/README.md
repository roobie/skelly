---
read_if:
  - you're judging how Holdout's mixed waves arrive and move without waiting through Holdout days
  - you change Holdout's wave roster, mixed releases or how this fixture selects arrival anchors
---

# Waves look

Open `/?start-mod=skelly.deadvox.scenario.holdout.waves-look#{debug:true}`.

The look uses Holdout's roster and prices but opens every kind from the start and skips the wait for night,
so a few minutes show several mixed waves. See `starts.content.ts`, `waves` and `anchors`.

1. Mixed release: the first wave appears at one side of the pad within a minute. Each kind in it moves as its own
   group from the same spot towards the same target, so runners pull ahead and slower kinds, such as crawlers and
   brutes, fall behind.
2. Arrival sides: each later wave appears at the north, east, south or west side, drawn afresh for every wave, so a
   side may repeat.
3. Loot-bearing shamblers: when one comes, kill a military, medic, worker or farmer shambler: it drops its
   kind's pocket loot where it falls.

The look does not judge Holdout's day-scale pacing, its first-night pressure or whether wave loot competes with raids
on specialist sites. The Holdout debug look shows Holdout's first-night probe size on the real site within a minute
(`/?start-mod=skelly.deadvox.scenario.holdout.debug#{debug:true}`); the pacing itself needs a Holdout play check.
