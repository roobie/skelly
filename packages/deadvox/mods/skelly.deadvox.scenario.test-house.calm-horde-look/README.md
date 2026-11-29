---
read_if:
  - you're reviewing calm horde movement or unwanted obstacle bashing by eye
---

# Calm horde look

Open `/?start-mod=skelly.deadvox.scenario.test-house.calm-horde-look#{debug:true}`.
The fixture exists so the observer can watch individual movement beside a wall
without riling the horde. Its sensory override is review-only; see `actors.jsonnet`.
The start uses the shared fixture kit so skill setup cannot distract from the check;
see `tools/jsonnet/lib/start-kit.libsonnet`, `fixture`.

Watch for independent strolls, pauses and look-arounds, rather than a formation
sliding together. Calm members touching the garden wall should leave it alone.
The placement belongs to `layouts.jsonnet`; movement and bash policy belong to
`packages/engine/src/core/agent.ts`, `AgentController.resolveAttention` and
`AgentController.bashObstacle`.
