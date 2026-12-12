---
read_if:
  - you stage or check calm horde lamp investigation, completion, blocked-lamp bashing or give-up by eye
  - you're checking lamp selection beside a remembered nearer lamp
  - you're checking group-level non-carried light attraction and habituation
---

# Calm horde lamps at night

Open `/?start-mod=skelly.deadvox.scenario.test-house.calm-horde-lamps-look#{debug:true,actorposetrace:true}`.
The start supplies max skills, lit lamps and calm groups; no spawning or lighting setup is needed.
The noon calm and arrival looks are separate. Each group is drawn to a lamp it sees as a group
and by its members one by one, so both run here. A group drawn by a lamp attends to a place, so it
bashes what is in its way now and then (`packages/deadvox/DESIGN.md`, "Senses and AI"). What a
group does not see, behind a wall, in sunlight or carried by the player, is proved in
`packages/deadvox/test/hordeLight.test.ts`.

1. Watch the group beside the open lamps. Members should approach and search, including looking away
   and strolling during search, without repeatedly dropping into calm wandering and reacquiring the same lamp.
   At the end they can wander or attend the farther lamp even while the nearer spent lamp remains visible,
   and the group does not walk back to a lamp it has searched.
2. Watch the group facing the fenced lamp. Members should try to reach it and bash the fence now and
   then, not on every attack cooldown. A shambler's blow is too weak to harm chain link, so the fence
   stays whole; after a while the group gives up and wanders, without immediately starting the same
   attempt again.

Switching, removal and two lamps in turn are checked in
`packages/deadvox/mods/skelly.deadvox.scenario.test-house.calm-horde-relit-look/README.md`, "Calm horde, relit lamps".
Review-only patience is shorter so completion and fence departure fit one check; the sight cone and
look-around remain shared. See `actors.jsonnet`; placement belongs to `layouts.jsonnet` and `starts.content.ts`.
If the motion churns, press **Export** in **Actor pose trace** and send the capture.
