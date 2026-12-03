---
read_if:
  - you review waiting-practice recovery or compare fed and starved sleep
---

# Waiting-practice recovery fixture

Use `?start-mod=skelly.deadvox.scenario.test-house.waiting-practice-look` or
`?start-mod=skelly.deadvox.scenario.test-house.waiting-practice-starved-look`.
The paired starts isolate recovery rather than requiring exercise first. The
bed is on the showroom deck and the alarm is in the hoodie's front pocket. Sleep normally;
debug time skip deliberately stops sleep and cannot demonstrate conversion.

Inspect the fixture skill through the opened skills surface and its queued raw
work through `Character.snapshotState` in `packages/engine/src/core/character.ts`.
The fed start can progress; the starved companion must not. Interrupt and resume,
or save during sleep and Continue, to compare the same recovery in pieces.
Set an alarm beyond full recovery to check that remaining sleep earns nothing.
No player-visible waiting cue is introduced by this fixture.

The fixture slows nourishment loss and starvation damage so observation does
not require racing a lethal clock. Its skill and accelerated sleep are isolated from the
ordinary profile; see `fixture.libsonnet`.
