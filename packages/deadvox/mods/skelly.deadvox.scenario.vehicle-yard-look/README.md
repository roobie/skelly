---
read_if:
  - you review by eye or by play the classic 4×4 or the military cargo truck
  - you check how a person stands against a parked vehicle
  - you check a vehicle seat that slides or tips, or the door a seat is entered by
  - you try swapping a wheel between parked cars
  - you review the military supply depot's yard or the vehicle shed with the cargo truck's wreck
---

# Vehicle yard look

Open the [start](/?start-mod=skelly.deadvox.scenario.vehicle-yard-look#{debug:true}), or open it
[at the wheel of the 4×4](/?start-mod=skelly.deadvox.scenario.vehicle-yard-look#{debug:true,drive:chase}). The hash
takes the nearest build in the named view; see `packages/deadvox/src/debug/index.ts`, `startingDriveView`.
It stands with its engine off, so hold the starter before driving
(`packages/mods/skelly.controls/controls.jsonnet`, "drive.starter").

At noon on a hardstand, facing builds parked side by side, among them a shut 4×4, a 4×4 standing open to show its
seats, a saloon, a hatchback with badly worn wheels beside it, and an armoured carrier. A wrench lies on the ground
between the saloon and the hatchback. The military supply depot and the vehicle shed stand behind them, with the cargo
truck's wreck in the depot's yard and the shed's bays. See `layouts.content.ts`.

Try the wheels:

- Swap a wheel between the saloon and the hatchback. The dot beside a fitted wheel shows its condition: green on the
  saloon's own, orange on the hatchback's.
  1. Inspect the saloon and take a wheel off; it lands at your feet. Wield it, walk a good few steps clear of both
     cars and drop it, so that it is not offered in the next steps.
  2. Take a wheel off the hatchback and fit it at the saloon's empty wheel.
  3. Fetch the saloon's wheel and fit it at the hatchback's empty wheel.
- On a 4×4, take a wheel off, take the spare from the carrier into your hand, and fit it.

The wrench has to be within reach while you work, so take it with you to the 4×4.

Judge these by eye and by play:

- whether, walking up to the 4×4's side, the saloon and the carrier's sloped front, you stop close against what is
  drawn, slide along a slanted face, and pass where the shape leaves a gap;
- whether the rebuilt 4×4 reads right, outside and through its open doors;
- whether a tap on a front seat slides it and a tap on a seat back or the rear squab tips it, and whether getting in
  still goes by the door, never by a tipped seat;
- whether a driver seated in a slid seat sits where the seat now is;
- whether the 4×4 and the truck drive as they should;
- whether the truck's headlamps sit in the wings and its spare wheel on its cradle reads right;
- whether the trucks' wrecks fit the depot's yard and the shed's bays, the yard's road still leading in past them.

The Holdout motor pool's parked trucks are in the military complex look; see
`packages/deadvox/mods/skelly.deadvox.scenario.holdout.military-complex-look/README.md`.
