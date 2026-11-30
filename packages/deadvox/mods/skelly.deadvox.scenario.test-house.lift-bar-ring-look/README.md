---
read_if:
  - you review lifting a door bar through the door's action ring or boarding admission
---

# Lift bar ring look

Open `/?start-mod=skelly.deadvox.scenario.test-house.lift-bar-ring-look#{debug:true}`.

The spawn faces a shut detailed door with a door bar in the dominant hand, every skill at 10 and the door boarding recipe known, so the door's ring offers Board up as well as the bar lift. Fit the bar with the dominant use on the door, then hold interact on the door: choose Board up while the hands are empty and the door barred. Its refusal must show once with no picking prompt. Hold interact again: the ring must offer the bar lift, and choosing it must return the bar to the dominant hand. A hold on the door before the bar is fitted must show a ring with Board up alone. Choosing it with the bar in hand must show the full-hands refusal once and leave no picking prompt. Then drop the bar with a hold of the throw key and choose Board up again: picking starts, its prompt names the turn and stop keys, the turn key flips the ghost to the door's other face, and the stop key ends picking. Picking up the bar while picking must end it with the same refusal. From the crafting screen, enter boarding picking without a chosen door and aim at a barred door: the refusal and cancel remain, but turn must not be offered. Aim at a free door: turn returns. A confirm on a refused spot must keep picking, because another aim can answer it. See `packages/deadvox/INTERFACE.md`, "Action admission".
