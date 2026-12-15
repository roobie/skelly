---
read_if:
  - you change the held compass's look, readability, lighting or placement
  - you prepare a compass preview or change its hand preferences
---

# Held compass

The compass is a held object, not HUD text, so its information stays attached to the item. It must not add a second gameplay input or hand-motion authority. See `packages/presentation/src/render/compass.ts`, `createCompass`, and `packages/engine/src/core/coords.ts`, `compassBearing`.

The compass reads as a magnetic needle compass: a light card with bold cardinal marks and a long needle with a coloured north end, on a centre pin. A screen is illegible at hand distance, while a few large analogue shapes still read at that size. Its colours, marks and proportions are content on the model. See `packages/mods/skelly.hand-tools/models-hand-tools.content.ts`, `dial`, and `packages/engine/src/core/schema/models.ts`, `CompassDialSchema`.

The whole card turns with the needle, so its letters always name real directions and the mark on the rim reads the heading. It uses the world's canonical north convention and converts actor yaw to a clockwise bearing. See `packages/engine/src/core/coords.ts`, `WORLD_NORTH`.

A live handheld uses its exported model plus live parts on the model's display and named anchors. The world and hand therefore share one model while the card stays dynamic. How a display is held is in `DESIGN.md`, "Held screens". See `packages/presentation/src/render/actorAnimator.ts`, `ActorAnimator`, and `packages/skelly-assets/tools/packages/thing-authoring-tool/src/catalogue.ts`, `buildItem`.

The compass is dark at night: it has no glow and no light of its own. It is a plain physical object with no self-lit parts, so it is lit like the rest of the held model and darkens with the world's light.

The compass remains a prototype: its casing and grip art and its final size are unresolved. A preview uses the spawn menu or a mod-owned start row and must not replace restored hands; restoration owns the saved inventory. See `packages/engine/src/core/startState.ts`, `applyStartState`.

A wristwatch may reuse held-display ownership, but it must show read-only calendar time and must not advance the simulation clock.
