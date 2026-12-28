---
read_if:
  - you check by play that a driver works their own door while the car is moving
  - you change how a moving car takes a door opened or shut, or what its prompt offers
---

# Doors on the move look

Open the start [at the wheel](/?start-mod=skelly.deadvox.scenario.doors-moving-look#{debug:true,drive:seat}).
Drive as in any car (`packages/mods/skelly.controls/controls.jsonnet`, the `drive.` rows) and work the door with the
world-interaction key, looking at the door beside you.

- **At rest.** Tap to open the door and tap again to shut it. With the door open and still, a hold gets you out;
  shut, it keeps you in.
- **On the move.** Start the engine and pull away, then tap the door: it swings while the car rolls. A hold says it
  is still moving, and you stay in.
- **The post.** Open the door before the post on your side. The shut car passes it; the open door catches. Back off,
  shut the door and drive past.
- **The wall.** Stop close along the wall further on and tap: the door has no room, and says so.
- **Parked open.** Stop on open ground with the door open and let the car come to rest: it stays open.

Why the door works on a moving car and nothing else does is in
`packages/deadvox/docs/vehicles.md`, "A moving build".
