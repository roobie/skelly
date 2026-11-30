---
read_if:
  - you're reviewing calm horde movement, vocals, or unwanted obstacle bashing by eye
  - you're reviewing a wave's arrival hold at the player's wall
---

# Calm horde look

Open `/?start-mod=skelly.deadvox.scenario.test-house.calm-horde-look#{debug:true,actorposetrace:true}`.
When it vibrates, press **Export** in **Actor pose trace** and send the file.
The link starts the rolling capture so no manual recording setup is needed.
The fixture exists so the observer can watch individual movement beside a wall
without riling the horde. Its sensory override is review-only; see `actors.jsonnet`.
The start uses the shared fixture kit so skill setup cannot distract from the check;
see `tools/jsonnet/lib/start-kit.libsonnet`, `fixture`.

Watch for independent strolls, pauses and look-arounds, rather than a formation
sliding together or flickering between walking and rest. Calm members touching
the garden wall should leave it alone and vocalise rarely, without alert calls.
The placement belongs to `layouts.jsonnet`; movement and bash policy belong to
`packages/engine/src/core/agent.ts`, `AgentController.resolveAttention` and
`AgentController.bashObstacle`.

## Arrival hold

Open `/?start-mod=skelly.deadvox.scenario.test-house.riled-arrival-look#{debug:true}`.
This companion puts an arriving wave across the garden wall from the observer,
without replacing the calm check. Stay behind the wall: the wave should bash
intermittently during its arrival hold, then leave the wall alone and return to
independent strolls, pauses and looks. The sensory override prevents perception
from masking the end of the hold.

An authored release target avoids manual wave setup and uses the same release
path as scenario events. See `packages/engine/src/core/actorSpawns.ts`, `ActorSpawner.onColumn`.
Placement belongs to `../skelly.deadvox.scenario.test-house.riled-arrival-look/layouts.jsonnet`;
the hold belongs to `packages/engine/src/core/agentHorde.ts`, `AgentHorde.updateHordes`;
its tuning belongs to `packages/deadvox/mods/skelly.deadvox.actors/enemies.jsonnet`, `agent`.
