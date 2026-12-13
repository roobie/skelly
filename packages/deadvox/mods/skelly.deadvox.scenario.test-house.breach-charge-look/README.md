---
read_if:
  - you review breach-charge placement, support motion, recovery, release or blast behaviour
  - you change the breach-charge look start or its timed checks
---

# Breach charge look

Open the [fixture](/?start-mod=skelly.deadvox.scenario.test-house.breach-charge-look#{debug:true}) and start a new world. The fixture exists to make the check immediate: a charge is held, spares and the destruction tool are in the worn bag, skills are at their top level, and the bays have a clear walking approach. There is no console setup.

The fixture's short-fuse variant is for blast checks without waiting. Its save-check variant leaves time to save and restore a running fuse. Neither changes the production item's timer. See `items.jsonnet` and `starts.content.ts`.

## Reset and route

Start a new world from the fixture link between destructive checks; reloading or continuing a save preserves damage and is not a reset. Nearby bays can suffer collateral damage, so do not use a previously blasted bay as the control for another check. Saves require HTTPS or a browser-trusted local origin.

Spawn faces the movable crate on its raised timber pad. Walking west along the open front reaches the door, retrieval post, enclosed pocket, removable post, mixed timber/masonry wall and masonry enclosure. Every check is reachable on foot; the enclosed pocket is inspected through its high slot, not entered. See `layouts.jsonnet`.

## Checks

- **Pinned placement and recovery:** place the held charge on the retrieval post without pulling its pin. It remains inert. Recover it with a tap, which pockets it, or the hold ring's Wield; it is the same item, not newly issued stock. A refused aimed spot keeps picking; losing the held subject ends the mode and reports its refusal once.
- **Door support:** place an inert charge on the leaf. Open and close the door: the attachment follows the leaf. Repeat with a short-fuse charge, pulling the pin before placement. The leaf is a material contact even while swung open; after detonation the consumed charge does not also appear loose. An inert charge elsewhere on a destroyed leaf falls rather than disappearing.
- **Movable support:** place an inert charge on the crate. Lifting is refused while charged. Push it across the pad and off its edge: the charge follows sliding and falling. Recover the charge, then lift the crate; the charged refusal is gone. The fixture crate is light enough that weight does not hide this check.
- **Support removal:** place an inert charge on the removable timber post, then use the supplied tool on that host away from the attachment. The charge becomes a loose, recoverable item. Repeat with the save-check variant after pulling its pin: support loss does not reset or stop the running fuse.
- **Refused release:** keep the inert stock in the enclosed pocket; it fills the only landing floor. Aim through the high slot and place an inert charge on the underside of the timber lid. Attempt to destroy the lid with the tool, away from the attachment. With no landing available, the host and attached item remain. Recover the attached item to end the check safely; do not empty the pocket first.
- **Supported breach and shielding:** use a short-fuse charge on the front of the thick masonry enclosure. Step clear before it fires. The host and its face neighbours receive the supported material blow; the prepared body behind the intact wall is not retroactively exposed by the holes this explosion makes. The enclosure's actor is deliberately unresponsive so preparing a blast does not turn the check into combat.
- **Loose comparison:** reset, then throw a short-fuse charge near the mixed wall instead of placing it. It acts radially rather than acquiring a support through proximity. Reset and place one on the wall for the supported comparison. Damage beyond direct support contacts still depends on distance, shielding and material.
- **Pin pulled in place:** reset, then place the held charge and a spare on the mixed wall without pulling their pins. Aim at one and hold the interaction key: the ring offers Wield and Pull pin. Choose Pull pin: it arms where it sits, and the hint on that charge offers only pocketing and wielding again. Arm the other the same way, step clear, and each fires at its own face after its fuse. Then place two save-check charges inert. Pull one's pin in place and recover it at once: its fuse keeps running in the hand. Pull the other's pin in place, save and reload: it is still placed and its remaining fuse carries on rather than restarting.
- **Live recovery and save:** pull the save-check charge's pin, place it on the retrieval post, recover it, and place it again. Its internal fuse continues throughout. Save a mounted one, reload that save and finish the check; save/restore does not grant another full fuse or detach it. Reset rather than waiting if the remaining burn is not the observation being checked.

These checks exercise one conserved owner and the support rule, not a second explosive-specific placement mode. See `packages/deadvox/INTERACTIONS.md` and `packages/deadvox/DESIGN.md`, "Breach charge".
