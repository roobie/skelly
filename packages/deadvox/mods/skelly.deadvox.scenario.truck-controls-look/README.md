---
read_if:
  - you want to check the cargo truck's pedals and speedometer needle as it is driven, change how the drive spike moves them or use drive:pedals or drive:gauges
---

# Truck controls look

Both links seat you at the cargo truck's wheel with the wireframe hidden, and the raised exposure lifts the cab out of
its own shade.

- [Pedals](/?start-mod=skelly.deadvox.scenario.truck-controls-look#{debug:true,radius:32,exposure:2,at:[-6,4.5],drive:pedals}):
  `drive:pedals` stands the view low beside the driver's legs, where the knees do not hide the pedals.
  See `packages/deadvox/src/debug/driveSpike/driveCamera.ts`, `pedalsVantage`.
- [Speedometer](/?start-mod=skelly.deadvox.scenario.truck-controls-look#{debug:true,radius:32,exposure:2,at:[-6,4.5],drive:gauges}):
  `drive:gauges` aims the driver's own eyes at the dial, through the steering wheel as a driver sees it.

Standing still, hold the brake: the brake pedal should go down and come back up when you let go. Hold the throttle:
the accelerator should go down as far as the throttle is open. In the speedometer view, drive off: the needle should
climb from zero as the truck gathers speed, sink back as it slows, and rest on its stop past the top of the dial. The
clutch pedal stays up, because the clutch works itself; see `packages/deadvox/docs/vehicle-feasibility.md`,
"Drive spike driver and views". The mouse looks around in both views.
