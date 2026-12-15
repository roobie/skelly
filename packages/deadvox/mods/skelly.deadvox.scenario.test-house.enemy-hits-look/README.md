---
read_if:
  - you check by eye or by play how hard each enemy hits, and how much a guard takes off
  - you change the look strip's start, an actor's strike, the player's guard or how far actors hear a fight
---

# Enemy hits look

Open the [fixture](/?start-mod=skelly.deadvox.scenario.test-house.enemy-hits-look#{debug:true}). Open it again to reset.

A guard has to feel different from an open stance against every enemy, and the brute has to hit hardest. This fixture puts the shambler, the runner, the brute and the crawler each in its own closed arena along one walkway, at noon, with production actors and a sledgehammer in your hands, so each fight comes when you open its door and not before. The arenas stand farther apart than any of them hears the loudest blow a fight can make through its walls, so an earlier fight never wakes a later actor; `packages/deadvox/test/furnitureShoveLook.test.ts` holds the authored spacing to the engine's hearing rule. The strip's shared layout comes from `../skelly.deadvox.scenario.test-house/look-strip.libsonnet`, `site`, and its start from `tools/content/lib/test-house.ts`, `lookStripStart`. The actors' blows belong to `packages/engine/src/core/agent.ts`, `AgentController`.

## Check

You start on the walkway in front of the shambler's door. From west to east the arenas hold the shambler, the runner, the brute and the crawler. For each:

1. **Approach.** Sprint (**Shift**) along the walkway to the next door, then walk (**Z**) the last few steps, so your footsteps do not wake the actor early.
2. **Open.** Face the door and open it (**F**). Step in, go left round the end of the wall in front of you, and stand in the open half of the arena. The actor comes to you.
3. **Unguarded.** Let it hit you a few times. Read your health in the stats readout (toggle the HUD with **Backquote** if it is hidden); each blow takes the full hit.
4. **Guarded.** Hold the right mouse button and let it hit you a few more times. Each blow takes much less than an open one, or nothing. The brute hits hardest in both stances.
5. **Kill.** Hold the right mouse button and strike with the left until the actor goes down. Hold **F2** and press **Y** to show the melee aim readout: the hit region's health, the distance and the reach. The last-hit line under it shows each of your blows: the region, the damage and the region's health before and after.

Bandages ride in the worn backpack if you need to heal between arenas.
