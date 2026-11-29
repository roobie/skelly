---
read_if:
  - you're reviewing wave arrival, its riled hold, or calm horde movement by eye
---

# Calm horde look

Open `/?start-mod=skelly.deadvox.scenario.test-house.calm-horde-look#{debug:true}`.
The fixture puts an arriving wave outside the observer's garden wall so finding
prey can be checked without setting up a fort. Its sensory override is review-only:
it prevents sight or sound from obscuring the release hold; see `actors.jsonnet`.
The start uses the shared fixture kit so skill setup cannot distract from the check;
see `tools/jsonnet/lib/start-kit.libsonnet`, `fixture`.

Stay behind the wall. The wave should bash intermittently during its arrival hold,
then leave the wall alone and return to independent strolls, pauses and looks.
The hold and proximity tuning belong to
`packages/deadvox/mods/skelly.deadvox.actors/enemies.jsonnet`, `agent`;
the release hold belongs to `packages/engine/src/core/agentHorde.ts`, `AgentHorde.updateHordes`.
An authored release target avoids manual wave setup and uses the same release
path as scenario events. See `packages/engine/src/core/actorSpawns.ts`, `ActorSpawner.onColumn`.
The placement belongs to `layouts.jsonnet`; movement and bash policy belong to
`packages/engine/src/core/agent.ts`, `AgentController.resolveAttention` and
`AgentController.bashObstacle`.
