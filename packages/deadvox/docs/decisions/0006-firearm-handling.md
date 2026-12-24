---
read_if:
  - you're changing the firearm model contract between the gun authoring tool and Deadvox
  - you're changing mechanical firearm state or its presentation boundary
  - you're evaluating firearm attachment effects
  - you're changing firearm hold poses or their anatomical reach
  - you're changing first-person/world pose ownership
tags: [deadvox, gun-authoring-tool, adr, firearms, export, feel]
---

# 6. Firearm handling across the gun authoring tool and Deadvox

[[THIS is_grounded_by: ../../EPIC.md]]
[[THIS is_grounded_by: ../../DESIGN.md]]
[[THIS is_grounded_by: ../../../skelly-assets/tools/packages/gun-authoring-tool/PROJECT.md]]

**Status:** accepted.

## Decision

The gun authoring tool owns firearm model and action data; Deadvox validates and consumes that export. The projects may evolve the format together because preserving old exports is not a goal. The contract keeps geometry, simulation state and handling connected, and requires the gun authoring tool to export models Deadvox validates and loads.

Mechanical state—cycle, ammunition and magazine contents—belongs to the simulation and must not depend on renderer timing. Animation, sound, muzzle flash, recoil display and flying cases are presentation. Cycle differences that change weapon behavior remain firearm data. Timelines and ballistic figures are gameplay estimates, not measured firearm specifications.

Trigger selection is content, independent of the mechanical cycle: a self-loading action does not imply held-trigger fire. Semi-automatic pulls use input edges, while the simulation's cycle still prevents overlapping shots; absent selection retains automatic cadence for existing cycling guns. See `packages/engine/src/core/schema/models.ts`, `ActionSchema`, `packages/engine/src/game/firearmTrigger.ts`, `FirearmTrigger`, and `packages/engine/src/game/firearmHandling.ts`, `FirearmMechanics`.

A pistol needs two palm contacts without a shoulder seat: treating its grip as a long-gun stock turns the muzzle away from aim. Hip follows a compressed ready technique, with elbows down, forearms forward and a level muzzle; ADS carries the gun on the firing hand's eye, within fixed arm reach, with shoulders and head level. The figure's ADS torso and head rolls lift a long gun's dominant shoulder under its stock; a free-held gun follows the eye, so those rolls carry it to the off side and read as the other hand, and the pistol's content overrides them. A long gun keeps the view's eye, where its stock seat brings the cheek. See `packages/engine/src/core/heldPose.ts`, `heldAdsEye`; and `packages/engine/src/core/adsView.ts`, `adsRollDegrees`. Contacts sit on the grip rather than beside the slide, so closed fingers wrap the front strap and the support hand cups the firing hand. Both holds must fit fixed anatomy, not stretched arms or wider joint limits. An authored elbow bend hint uses the existing solver's bend-side input: an outward-only hint can fold a compressed forearm back toward the chest rather than forward from the elbow. See `packages/engine/src/core/heldPose.ts`, `heldFirearmTransform`, and `packages/presentation/src/render/heldPresentation.ts`, `HeldPresentation.solve`.

The world actor owns the final solve. First person observes that body; the optical adapter consumes its cached joints rather than solving another pose. An observer or camera-clearance offset must not move anatomical shoulders. Content separates physical standoff from viewing distance: a pitch curve brings the pistol closer along its sight line to preserve fixed arm reach, while the shared ADS camera fit supplies bounded framing that the camera's wall sweep keeps out of walls. See `packages/presentation/src/render/heldViews.ts`, `createHeldViews`; `packages/presentation/src/render/heldPresentation.ts`, `HeldPresentation.copyPose`; `packages/engine/src/core/heldPose.ts`, `heldAdsStandoffMetres`; `packages/engine/src/core/adsView.ts`, `adsCameraEye`; and `packages/presentation/src/render/ownCamera.ts`, `clearOwnCamera`.

Slide-racking uses the shared support-hand path with an authored contact and an approach before slide movement, so the slide cannot leave before the hand reaches it. See `packages/presentation/src/render/actorAnimator.ts`, `ActorAnimator`.

Spent cases are saved as a calibre-specific count on the block where they land. Deterministic scatter makes them recoverable without saving a physics body per shot. See `packages/engine/src/game/firearmHandling.ts`, `FirearmMechanics.ejectionDrop`, and `packages/engine/src/core/scatterPile.ts`, `spentCaseScatter`.

Fitted attachments remain separate item instances. Their exported appearance and authored geometry must not inherit the host firearm's finish; see `packages/presentation/src/render/itemLook.ts`, `itemLook`, and `packages/presentation/src/render/models.ts`, `ModelLibrary.part`. The gun authoring tool derives suppressor mass from geometry and material. Effects are authored by type; the shared muzzle rule accounts for weight and distance from the hands. Heat, smoke, accuracy loss and fouling remain deferred until their supporting systems exist.

The model contract is defined by the gun authoring tool's `packages/skelly-assets/tools/packages/gun-authoring-tool/src/gun/exportGlb.ts`, `exportGunGlb`, and Deadvox's `packages/engine/src/core/schema.ts`, `ModelSchema`. The acceptance check is that Deadvox validates and loads the gun authoring tool's export.

## Open questions

- Independently coloured instances wait for #2106. Two copies of one item, an attachment and its host gun included, differ on their own, so the appearance belongs to the instance and survives saves; a model looked up by item type cannot do that. Loot rolls a weighted value and authored placement may pin one, else the type's default holds. Which items get variants remains open.
- Whether physical recoil affects more than presentation remains open.
- Whether piles keep steel-cased and brass cases separate remains open.
