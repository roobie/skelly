---
read_if:
  - you add or change how a driven vehicle sounds (its engine, its tyres on the ground)
  - you decide where a vehicle's sound data lives, or what feeds it
  - you replace the drive spike's stand-in engine speed or slip with the driveline or tyre model's
  - you ask why a car with a swapped engine or wheel sounds different, or why one build is silent
tags: [deadvox, adr, vehicles, audio, content]
---

# 16. Vehicle voices: synthesized live, data on the parts

**Status:** accepted; the drive spike feeds it stand-in engine speed and slip until #2255 supplies the real ones.

## Context

A driven car is heard through its engine and through its tyres on the ground. Both change continuously with
state: engine speed and load, and each wheel's contact, rolling speed, slip and ground. The simulation measures a
wheel's contact and rolling speed and the ground under it, but has no engine speed or slip yet; #2255 adds them.
The sound pipeline plays recorded or rendered one-shots and loops of them; see
`packages/engine/src/core/soundSynth.ts`, `renderSoundRecipe`, and
`packages/presentation/src/presentation/audio.ts`, `GameAudio`.

## Decision

- **Synthesized live, not looped samples.** A loop has one pitch, and a speed-following engine needs a pitch that
  glides with rpm, a timbre that brightens with load and a roll noise whose band follows speed and ground. A
  one-shot suits an impact; a hard landing or a kerb strike may use one later. The graph is in
  `packages/presentation/src/presentation/vehicleSynth.ts`, `VehicleSynth`, and
  `packages/presentation/src/presentation/audio.ts`, `updateVehicleVoices`, routes it through the same world category and wall filter as a world loop, so volumes, occlusion and distance
  need nothing new.
- **A plain sound state between the vehicle and the voice.** The voices read only
  `packages/engine/src/core/vehicleSound.ts`, `VehicleSoundState` (engine speed and load; per wheel contact,
  rolling speed, slip and ground), and `vehicleVoiceParams` maps it to synth settings without Web Audio. The drive
  spike fills it from stand-ins; the driveline stage supplies real engine speed and the tyre stage real slip, and
  the voices do not change. The mapping is pure, so its contracts are tested without a browser.
- **Data on the part that has the property**, as `0015-handling-on-parts.md` rules for handling. An engine part
  carries `vehicle.engineVoice`, a wheel part `vehicle.tyreVoice`, each paired with the `power` or `wheel`
  capability by `packages/engine/src/core/vehicleBlueprint.ts`. Sound content (the `sounds` section) was the
  alternative; it is keyed by event and cannot say which engine a build has, so a swapped engine would sound as the
  old one. A part without a voice, and so a build without any, is silent rather than wrong.
- **Ground by footstep event.** A tyre voice names its ground rows by the footstep event of the block under the
  wheel (`packages/engine/src/core/schema/blocks.ts`, `footsteps`), so each block already sounds as it steps and no
  second block field says what a tyre hears.
- **One tyre voice per vehicle.** Wheels are grouped: the loudness is the mean over the wheels that have a voice, so
  airborne wheels take their share away, and the loudest wheel squeals. A voice per wheel would multiply noise nodes
  by the wheels of a truck for a sound heard as one.
- **Presentation only.** The voices read the simulation and write nothing back, and no state they hold is saved, so
  recorded laps replay. The voice modules stay outside the simulation graph
  (`packages/deadvox/tools/simulationFingerprint.ts`, `SIMULATION_EXCLUSIONS`), while the voice fields on parts are
  content, so adding or retuning one changes content identity and the simulation fingerprint like any content change.

## Limits

A tracked build's belt stations carry no wheel part, so a track is silent until a track part has a voice of its
own. The stand-in engine speed is a fixed five-gear map of the spike, and its slip is the car's side-slip and a
locked wheel under the brake; both exist to give the spike's drive something to hear.
