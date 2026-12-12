---
read_if:
  - you stage or check the look where a spent lamp seen dark draws a calm horde again
  - you're checking by eye that a calm horde does not go back and forth between two lit lamps
  - you change `packages/engine/src/core/lightMemory.ts` or `packages/engine/src/core/agentPerception.ts`, `seesSpotDark`
---

# Calm horde, relit lamps

Open `/?start-mod=skelly.deadvox.scenario.test-house.calm-horde-relit-look#{debug:true}`.

At midnight a calm group stands in a chain-link pen. You start in a plank room opposite, past its night sight, with
max skills and matches. The room's west wall has an open gap before one lit lamp, and a window with a closed curtain
before the other. A spare unlit lamp lies at your feet. The fence lets the group see the lamps and never reach them,
so it can only try, give up and wander. Stay in the room, and walk rather than run. The checks run in order from one
load. Members look around, so give them the time named; each reacts when it next looks.

1. **First lamp.** Wait a minute. Members facing the gap press against the fence towards its lamp, then give up and
   wander in the pen. They do not start on it again.
2. **Two lit lamps.** Draw the curtain open. Members attend the window's lamp, give up and wander, and leave both lit
   lamps alone from then on. Members that had not finished with the first lamp can take turns between the two for a
   while before they give up; a member that finished with both does not go back to either.
3. **Switched in view.** Put out the lamp at the gap, wait a minute, and light it again. Members that looked at the
   dark gap press towards it once more, then give up.
4. **Switched out of view.** Close the curtain. Put out the window's lamp, light it again, and draw the curtain open.
   No member attends it.
5. **A later look.** Close the curtain, put out the window's lamp and draw the curtain open. Wait a minute, then light
   the lamp. Members that looked at the dark window attend it, although they never saw it go out.
6. **Taken away.** Once they wander again, put out the window's lamp, take it off its plinth, and wait a minute. Set the
   spare lamp on the same plinth and light it. Members that looked at the empty spot attend it as a new lamp.

The rule is in `packages/deadvox/DESIGN.md`, "Senses and AI". Review-only patience comes from the lamps look's
`actors.jsonnet`; placement belongs to `layouts.jsonnet` and `starts.content.ts`.
