---
read_if:
  - you're checking the siren's sound, power cuts or remote control by eye and ear
  - you're changing the siren look's hearing geometry
---

# Siren look

Start with `/?start-mod=skelly.deadvox.scenario.siren-look#{debug:true}`. The group ignores sight and footsteps
so the trip home doesn't spoil the check. The solar panel supplies power without competing for attention.

You start beside the silent red siren and its switch box, with a cable in each hand and the remote in your jeans.
Tap **F** to change a switch; hold a hand's use key to plug its cable in.

- Tap the siren on, and tap the switch box off so nothing sounds yet.
- Join the two with the right-hand cable: hold use at the siren's socket, then at the switch box.
  Watch the hand go out to the socket, the plug appear in it and the cable run back to your hand. Let go early once:
  the hand comes back and nothing is plugged in.
- Move the remote into your right hand and hold use on the box to pair it. Its lamp is dark until then, flares as the
  pairing takes, and glows while the box is in range.
- Hold the left hand's use at the box, turn around, walk straight to the breaker by the solar panel and hold it again
  at **the breaker**, not the panel. Turn back to watch the siren and the group to its right.
- Press the remote. Listen for a continuous wail and watch the group approach the siren, not the breaker. Leave it
  on to see the group lose interest after it reaches the sound.
- Cut power with a tap on the breaker. The sound stops but the siren stays switched on. Close the breaker to hear it
  again. A brief interruption shouldn't renew interest. Save and continue to check that the cables, the switches and
  the pairing persist.
- Press the remote again. The siren falls silent; a group already on its way can still investigate its last target.
- With both hands empty, lift the switch box. Its cables vanish while you carry it and their plugs stay in it; set it
  down and they return.
- Hold **F** on a plug at the breaker to unplug it, and check that the cable's coil comes back to your hand.
  Then back away from the box until the plug pulls out, and watch its end drop.

See `packages/deadvox/test/sirenLook.test.ts` for the hearing check and `docs/electricity.md`, "Cable", for the
control rule.
