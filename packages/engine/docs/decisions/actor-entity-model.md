---
read_if:
  - changing the engine's actor entity representation
  - adding a kind of thing that may need actor-only behavior
  - considering an ECS, common store or component bag for actors
---

# Actor entity model

## Decision

Keep the actor entity model. Actors remain actor-owned records rather than ECS entities,
a common store or a component bag. Actor-specific behavior remains wired through
`src/core/agent.ts`, `AgentController`. This keeps actor outfits [#487](https://github.com/roobie/skelly/issues/487)
within the actor model.

## Reason

The crowd work [#1989](https://github.com/roobie/skelly/issues/1989) identifies solid-cell
lookups and separation as the costs to address. Changing the actor record layout would
leave those costs untouched.

## Revisit

Reconsider this decision only if either condition arises:

- A second kind of thing needs something only actors have, so its design would copy the
  `AgentController` wiring.
- After the solid-cell lookups are fixed, a profile shows time going to reading actor
  fields.
