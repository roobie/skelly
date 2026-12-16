---
read_if:
  - you're checking the siren's sound, power cuts or remote control by eye and ear
  - you're changing the siren look's hearing geometry
---

# Siren look

Start with `/?start-mod=skelly.deadvox.scenario.siren-look#{debug:true}`. The group ignores sight and footsteps
so the trip home doesn't spoil the check. The solar panel supplies power without competing for attention.

- Open inventory beside the silent red siren and pay out the cable. Turn around and go straight to the breaker by
  the solar panel. Connect at **the breaker**, not the panel. Stay beside it and turn back to watch the siren and
  the group to its right.
- Switch the siren on from the breaker's cable line. Listen for a continuous wail and watch the group approach
  the siren, not the breaker. Leave it on to see the group lose interest after it reaches the sound.
- Cut power at the breaker. The sound stops but the siren stays switched on. Close the breaker to hear it again.
  A brief interruption shouldn't renew interest. Save and continue to check that the cable and switch persist.
- Switch off at the cable line. The siren falls silent; a group already on its way can still investigate its last
  target. Take up the cable and check that the remote switch disappears.

See `packages/deadvox/test/sirenLook.test.ts` for the hearing check and `docs/electricity.md`, "Cable", for the
control rule.
