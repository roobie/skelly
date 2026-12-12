---
read_if:
  - you're checking placement reach, support or taken-cell refusals by eye
  - you're comparing beam placement at the showroom's lower and upper gaps
  - you're checking a long beam over a void or placing furniture from one reachable corner
  - you're reviewing steel clear-span collapse or its automatic fixture trigger
  - you change the beam look's start, its stock or its start-kit landing
---

# Beam placement look

Open `/?start-mod=skelly.deadvox.scenario.test-house.beam-look#{debug:true}`.
The look avoids stock-gathering setup so the review can concentrate on placement. Reachable
stockpile bags hold the supplies without overflowing loose piles or using bay cells needed for
refusal checks. Nearby container contents remain crafting sources without first gathering them.
See `starts.content.ts`, `starts`, and `packages/engine/src/core/reach.ts`, `reach`.

## Showroom comparison

From the starting spot, pick a timber beam across the lower east-west gap in the showroom,
then across the gap immediately above it. Both must be green: reaching any part of the
piece is enough. Turn the beam to see its axis change, then turn back. A refused tap must
speak its reason and leave picking active.

## Refusal bays

The concrete platform south of the showroom has prepared west-east gaps. Walk along its
west bank; the stock beside that bank serves the checks. The curated spaces live in
`refusal-bays.libsonnet`.

- The northern bay bridges the open gap. Build from the bank without entering the
  gap; the distant end must not turn red merely because it is beyond arm's reach. Decking
  the completed beam checks that it really carries a floor.
- The short gap with blackened bearings has nothing sound to rest on. Its failing cells
  must be red and its line must explain the missing support.
- The broad gap between concrete bearings is too wide for a timber beam. The whole ghost
  must fail, with the width refusal rather than a reach refusal.
- The short gap containing a shelf is taken only where the shelf stands. Those cells must
  be red while the unblocked cells stay green.
- The elevated short gap at the southern edge is beyond reach from the platform. Its
  whole ghost must be red and its line must be the single-target reach line.

Pick a shelf on a clear walkway while standing back from its near corner, so the near
corner is reachable and the far corner is not. The whole clear placement must be green.
Open the pinned placement review to read any refusal's distance or span detail; numbers
must not enter the play hint. During a started build, walking away from the whole piece
must stop work; returning must allow Continue.

## Steel comparison

The steel bays farther south preserve the clear-span comparison. The narrower bay's
members and deck stay overhead; the wider bay's central members and deck fall at startup.
End walls and ledges can remain because they have their own support. Stay outside the
falling area. Cutting an intact member checks the ordinary support-loss cascade; reloading
repeats the comparison without asking the tester to prepare a cut or wait for a burn.

`starts.content.ts`, `supportLoss`, queues the support owner below the oversized member without
removing a bearing. `layouts.jsonnet`, `templates`, owns the comparison geometry. The
material assumptions belong in
`packages/mods/skelly.natural-world/beam-calibration.libsonnet`; never tune a material limit
to rescue a fixture.
