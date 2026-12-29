---
read_if:
  - you review by eye or by play the classic 4×4 or the military cargo truck
  - you check how a person stands against a parked vehicle
  - you check a vehicle seat that slides or tips, or the door a seat is entered by
  - you try completing a parked car short of a wheel, or see why a part is refused there
  - you take a strut or an axle off a car and put it back, or see why a truck's axle is refused
  - you take an engine accessory or an exhaust off a car, or see why an engine is refused
  - you review the military supply depot's yard or the vehicle shed with the cargo truck's wreck
---

# Vehicle yard look

Open the [start](/?start-mod=skelly.deadvox.scenario.vehicle-yard-look#{debug:true}), or open it
[at the wheel of the 4×4](/?start-mod=skelly.deadvox.scenario.vehicle-yard-look#{debug:true,drive:chase}). The hash
takes the nearest build in the named view; see `packages/deadvox/src/debug/index.ts`, `startingDriveView`.
It stands with its engine off, so hold the starter before driving
(`packages/mods/skelly.controls/controls.jsonnet`, "drive.starter").

At noon on a hardstand, facing builds parked side by side, among them a shut 4×4, a 4×4 standing open to show its
seats, a saloon short a front wheel, a hatchback with worn wheels beside it, and an armoured carrier. A wrench and a scissor jack lie on the ground
between the saloon and the hatchback. The military supply depot and the vehicle shed stand behind them, with the cargo
truck's wreck in the depot's yard and the shed's bays. See `layouts.content.ts`.

Try the wheels:

- Complete the saloon: take a wheel off the hatchback, which lands at your feet, and fit it at the saloon's empty
  wheel.
- On a 4×4, take a wheel off, take the spare from the carrier into your hand, and fit it.
- Bring a 4×4 wheel to the saloon: its empty wheel lists it after any wheel that fits, refused by naming both hubs.

Both have to be within reach while you work, so take them with you to the 4×4.

Try the struts and axles, with the wrench and jack between the two cars:

- On the saloon, take a front strut off and put it back. What rests on it comes off first; the far one already lacks
  its wheel.
- Take off the saloon's rear axle, after what rests on it. Walk round the car as it lies, then put the axle, the brakes
  and the wheels back.
- Open "Work on" on the cargo truck: an axle says it takes lifting gear.

Try the engine and what hangs on it, with the same tools:

- Open the saloon's bonnet, take the alternator off and put it back. Do the same with a radiator hose.
- Take off the saloon's tailpipe and then the silencer, and put both back.
- Look at the engine's place in "Work on": it says it takes lifting gear.

Judge these by eye and by play:

- whether the engine's places read clearly in "Work on", fitted and empty;
- whether a car without a strut or an axle stands believably, and whether taking them off reads clearly in "Work on";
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
