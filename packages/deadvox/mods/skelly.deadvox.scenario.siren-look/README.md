---
read_if:
  - you're checking the siren's sound, power cuts or remote control by eye and ear
  - you're checking how a group attacks the siren and is drawn by it again
  - you're changing the siren look's hearing geometry
---

# Siren look

Start with `/?start-mod=skelly.deadvox.scenario.siren-look#{debug:true,save:true}`. The group ignores sight and footsteps
so the trip home doesn't spoil the check, and a jump here is a breath nobody hears. The solar panel supplies power
without competing for attention.

You start beside the silent red siren and its switch box. The short cable is in your right hand, the long one in your
left, and the remote is in your jeans. Tap **F** to change a switch; hold a hand's use key to plug its cable in. The
cables and the remote are this look's own, so the long cable only just reaches home. To save and continue, switch to
another browser tab for a moment (hiding the page saves), come back, reload and choose Continue.

- Tap the siren on, and tap the switch box off so nothing sounds yet.
- Join the two with the right-hand cable: hold use at the siren, then at the switch box. Watch the hand go out to the
  socket, the plug appear in it and the cable run back to your hand. Let go early once: nothing is plugged in.
- Plug the left-hand cable into the box, then open the inventory and drop the coil. Its plug comes out and the end
  falls. Put the coil back in your left hand.
- Drag the remote into your right hand and hold use on the box to pair it. Look up: its lamp, dark before, now glows
  while the box is in range.
- Hold the left hand's use at the box, turn around and walk straight to the breaker by the solar panel. Look back to see
  the cable tighten behind you. On the way, save and continue: the cable is still in the box and in your hand.
- Hold use at **the breaker**, not the panel. Turn back to watch the siren and the group around it.
- Press the remote. The lamp flares: listen for a continuous wail and watch the group approach the siren, not the
  breaker. Those that get to it strike it and the rest crowd round.
- While they strike, press the remote twice, as fast as you like: the siren stops and starts again, and they go back to
  it. Press it once: the siren falls silent, they stop striking and stray. Press it again to draw them back.
- Cut power with a tap on the breaker. The sound stops but the siren stays switched on. Close the breaker to hear it
  again, and watch the group come back.
- Save and continue while they strike: they carry on, and the laid cables, the switches and the pairing persist. Press
  the remote to silence the siren before it breaks.
- Press the remote once more and watch from a distance until the group has broken the siren: the wail stops, and the
  cable that was plugged into it comes loose.

The cable checks below don't need the siren.

- Aim at the plug in the breaker, hold **F**, pull to Unplug and let go: the coil comes back to your left hand. Step to
  your right, past the breaker, and walk on until the plug pulls out of the box. Hear the snap and watch the end drop.
- Walk back, plug the long cable into the box, walk home and plug it into the breaker again.
- Hold **T** to drop the remote, so both hands are empty. Hold **F** on the breaker's door to lift it: the cable
  vanishes while you carry it and its plug rides on the breaker. Walk a few steps further from the siren, look at the
  ground ahead and tap **F** to set it down. The plug snaps out, and the coil comes to lie by the switch box. The switch
  box lifts the same way.

See `packages/deadvox/test/sirenLook.test.ts` for the hearing and cable-length checks and `docs/electricity.md`,
"Cable", for the rules.
