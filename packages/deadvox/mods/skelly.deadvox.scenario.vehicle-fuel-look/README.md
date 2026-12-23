---
read_if:
  - you check by play that a held can fills and drains a parked vehicle's fuel tank
  - you change how a player pours into or draws from a fitted tank
---

# Vehicle fuel look

Open the [fuel start](/?start-mod=skelly.deadvox.scenario.vehicle-fuel-look). The link leaves debug off, so what
works here works in normal play. You hold a petrol can and a diesel can. The crane truck in front of you burns
diesel and the hatchback behind you burns petrol, so each can is also the other vehicle's wrong fuel.

- **The truck.** Aim at the tank under the near side and hold the world-interaction key
  (`packages/mods/skelly.controls/controls.jsonnet`, "world.interact") to pour in or draw out.
- **The hatchback.** Its tank is inside the body, out of aim. Hold the key on the car near its back to open the
  Work on screen; the tank's site lists the pours. The tank's name there opens its details, which offer the same
  pours and take a held can dragged onto the liquid line.
- **What to check.** The diesel can is refused by the hatchback and the petrol can by the truck, each saying why.
  An empty tank gives nothing to draw, and a full can takes nothing. The litres in the tank and the can add up to
  what you started with.

The tank is the fitted part's own vessel and follows the carried-container rules; see
`packages/deadvox/docs/vehicles.md`, "Fuel tanks hold liquid".
