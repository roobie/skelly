---
read_if:
  - you want to check steering wheel travel from the driver's seat, change how the drive spike draws it or use drive:wheel
---

# Steering wheel look

Open the [classic 4×4](/?start-mod=skelly.deadvox.scenario.steering-wheel-look#{debug:true,radius:32,exposure:2,drive:wheel})
or the [cargo truck](/?start-mod=skelly.deadvox.scenario.steering-wheel-look#{debug:true,radius:32,exposure:2,at:[-6,4.5],drive:wheel}).
`drive:wheel` aims the seat view at the steering column and hides the wireframe.
See `packages/deadvox/src/debug/driveSpike/driveCamera.ts`, `DriveCamera.showWheel`.
The links also lift the exposure so the dark spokes stand out inside the cab.

Steer left and right at a standstill, then release. Watch a spoke from the start of the turn:
it should go the way you steer, stay at lock while held and return to centre without the hub
wandering. A still can suggest the opposite direction after most of a revolution, or show
identical locks when they differ by whole turns.

The inside and outside tyres steer through different angles. Neither alone can tell the driver
how far they turned the wheel, so the drawing uses the last steering request the contact
model applied and the control's own travel. See `packages/deadvox/src/debug/driveSpike/spikeWorld.ts`,
`SpikeWorld.appliedSteer`, and `packages/deadvox/src/debug/driveSpike/carDrawing.ts`, `steeringMatrix`.
