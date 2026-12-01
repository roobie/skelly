---
read_if:
  - you check by eye or by play which blows shove a free piece of furniture and which only mark it
  - you change the shove rule, a striker's impulse, a piece's mass or how actors bash what blocks them
---

# Furniture shove look

Open the [fixture](/?start-mod=skelly.deadvox.scenario.test-house.furniture-shove-look#{debug:true}). Open it again to reset.

A blow shoves a free piece when the striker's impulse over the piece's live mass reaches the shove speed, and only marks it otherwise. This fixture lines up every case the rule has to get right along one walkway, at noon, with production actors, production pieces and a sledgehammer in your hands, so each case is a few steps from the last and none needs waiting or setup. Fists are the sledgehammer stowed; a spare sledgehammer and bandages ride in the worn backpack. Every actor starts its pursuit by seeing or hearing you, never by a written state. The rule belongs to `packages/engine/src/core/furnitureMove.ts`, `shoveFurniture`; the actors' blows to `packages/engine/src/core/agent.ts`, `AgentController.bashObstacle`; the bays to `layouts.jsonnet`.

Hold **F2** for the debug keys below.

## Check

Walk the bays in this order, east along the walkway from the yard.

1. **Calm horde.** Before anything makes noise, toggle the spectator camera (**F2+F6**) and look over the walled yard to your west. The horde strolls among its free crates and shelf, brushes past them and neither bashes nor shoves any. Toggle back.
2. **Your row.** In front of you stand an empty crate, a shelf and a crate packed with food. Stow the sledgehammer (**Tab**, select it with **Q**/**E**, **Enter**, **Tab**) and punch each: hold the right mouse button to ready and strike with the left. Each takes a mark and stays put. Take the sledgehammer back in hand (**Tab**, select it, **W**, **Tab**) and strike each again: each slides one step away from you.
3. **Backed pieces.** Freeze the actors (**F2+O**). Strike the crate against the wall and then the crate plugging the shambler's pen with the sledgehammer, from a long step back: closer in, the swing reaches over the crate to the shambler. Neither crate moves, and both take the same mark per blow. Unfreeze (**F2+O**).
4. **Edges.** Climb the step onto the deck. Strike the left shelf towards the far edge: it slides off and lands on the open ground. Strike the right shelf: the wardrobe below holds the landing, so it stays and takes the mark.
5. **Lanes.** Walk slowly past the slots. Each lane's actor sees you and bashes the piece plugging its pen. Facing the slots, the brute is the right lane of each pair. Brutes shove the empty crate, the shelf, the packed crate and the sandbag barricade into the room one step a blow; shamblers only mark theirs and must break them to get through.
6. **Arenas.** Open each door (**F**), step round the baffle and let the actor come: shambler, runner, brute, crawler from west to east. Take blows unguarded, then hold the guard (right mouse) and take more, and feel the difference in each. Finish each with the sledgehammer.

A shoved piece keeps its new place through save and continue.
