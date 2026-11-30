---
read_if:
  - you're checking calm horde lamp investigation, completion or blocked-lamp give-up by eye
  - you're checking lamp selection beside a remembered nearer lamp
---

# Calm horde lamps at night

Open `/?start-mod=skelly.deadvox.scenario.test-house.calm-horde-lamps-look#{debug:true,actorposetrace:true}`.
The start supplies max skills, lit lamps and calm groups; no spawning or lighting setup is needed.
The noon calm and arrival looks are separate and unchanged.

1. Watch the group beside the open lamps. Members should approach and search, including looking away
   and strolling during search, without repeatedly dropping into calm wandering and reacquiring the same lamp.
   At the end they can wander or attend the farther lamp even while the nearer spent lamp remains visible.
2. Watch the group facing the fenced lamp. Members should try to reach it, then give up and wander
   without bashing the fence or immediately starting the same attempt again.
3. The open lamp beside the observer can be switched off and lit again through its ordinary item actions,
   from beside a member looking at it or after moving behind that member. Switching is optional for the
   completion check, not setup. A missing light-source entry is not proof that a member saw darkness:
   observed-dark renewal needs an owner-backed absence contract before this is a renewal check.

The one remembered spot can be replaced by another completed lamp, so multiple lamps can alternate.
This look does not claim to fix that memory-capacity boundary.
Review-only patience is shorter so completion and fence departure fit one check; the sight cone and
look-around remain shared. See `actors.jsonnet`; placement belongs to `layouts.jsonnet` and `starts.jsonnet`.
If the motion churns, press **Export** in **Actor pose trace** and send the capture.
