---
read_if:
  - you add or change how a driven vehicle sounds (its engine, its tyres on the ground)
  - you decide where a vehicle's sound data lives, or what feeds it
  - you change which slip a tyre is heard by, or add a contact model that works out its tyres' slip
  - you ask why a car with a swapped engine or wheel sounds different, or why one build is silent
tags: [deadvox, adr, vehicles, audio, content]
---

# 16. Vehicle voices: synthesized live, data on the parts

**Status:** accepted.

## Context

A driven car is heard through its engine and through its tyres on the ground. Both change continuously with
state: engine speed and load, and each wheel's contact, rolling speed, slip and ground. The simulation measures a
wheel's contact and rolling speed and the ground under it, the driveline measures engine speed, and a contact model
that gives its wheels tyres works out their slip.
The sound pipeline plays recorded or rendered one-shots and loops of them; see
`packages/engine/src/core/soundSynth.ts`, `renderSoundRecipe`, and
`packages/presentation/src/presentation/audio.ts`, `GameAudio`.

## Decision

- **Synthesized live, not looped samples.** A loop has one pitch, and a speed-following engine needs a pitch that
  glides with rpm, a timbre that brightens with load and a roll noise whose band follows speed and ground. A
  one-shot suits an impact; a hard landing or a kerb strike may use one later. The graph is in
  `packages/presentation/src/presentation/vehicleSynth.ts`, `VehicleSynth`, and
  `packages/presentation/src/presentation/audio.ts`, `updateVehicleVoices`, routes it through the same world category
  and wall filter as a world loop, so volumes, occlusion and distance need nothing new. The car the listener sits in
  is the exception: it plays head-locked, through its engine voice's `cabin` lowpass and level instead of a wall,
  because a driver hears the engine through the firewall and the bonnet, and the same on every attitude of the car.
- **A plain sound state between the vehicle and the voice.** The voices read only
  `packages/engine/src/core/vehicleSound.ts`, `VehicleSoundState` (engine speed and load; per wheel contact,
  rolling speed, slip and ground), and `vehicleVoiceParams` maps it to synth settings without Web Audio. The
  mapping is pure, so its contracts are tested without a browser.
- **A tyre is heard by the slip its force follows, or by none.** The drive spike fills the state from the
  driveline's engine speed and from the slip each contact model states for its wheels
  (`packages/deadvox/src/debug/driveSpike/driveInput.ts`, `WheelPose`), which is the tyre model's own measure
  (`packages/engine/src/core/vehicleTyres.ts`, `tyreSlip`), so the voice and the force answer to one slip. A model
  with no tyre to slip, or one that leaves grip to the solver, states none and is heard gripping: a slip guessed
  from the car's motion and the pedals was the alternative, and it squeals for a tyre the model does not have and
  disagrees with the one beside it that does. The slip is read from the rim and the ground as a step leaves them
  (`packages/deadvox/src/debug/driveSpike/raycastModel.ts`, `slipLeft`). The rim the tyre's push is worked out
  from carries the whole step's drive before the tyre has pushed back, so it reads as a spin on every pull, and
  the ground from before the push reads a rim brought to the ground's speed as still slipping.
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
  content, so retuning one changes content identity like any content change; only their schema is simulation source.
- **The engine's resonances are fixed, and its sample loop is a worklet.** A synth whose resonances glide with the
  revs sounds like a toy: a real engine's exhaust, intake and body ring at lengths that do not change, and only the
  firing pulses follow the revs. Per-sample feedback delays and one crank clock cannot be built from Web Audio nodes,
  so the loop runs in an AudioWorklet whose model has no audio API in it
  (`packages/presentation/src/presentation/engineModel.ts`, `createEngineModel`); the body, the virtual bass and the
  cut of what no one hears stay nodes (`packages/presentation/src/presentation/engineSynth.ts`, `EngineSynth`).
- **The voice is data, size is litres in Jsonnet, and the revs range is the part's.** Every number that sets the
  sound's character is preset data under `EngineVoiceSchema`, so a mod changes an engine without code; what stays in
  code is the DSP's own arithmetic. Displacement is not a schema field: the Jsonnet preset helper derives level, body
  resonance and pipe lengths from one litres number, so a sizing rule is content that a mod can change. Idle and
  redline are not in the voice: the driveline's `vehicle.engine` on the same part already names them, and a second
  copy would drift from it, so the voice reads its shares against the part's own range
  (`packages/engine/src/core/vehicleSound.ts`, `voicesOfParts`).
- **Tyres.** Roll noise grows with speed, and its band follows the ground. Octave-band speed slopes after the
  CNOSSOS road-noise model and a track's own tones are not done; see Limits.

## Limits

The tyre voice is one band per ground and not CNOSSOS octave bands, and a track has no tones.

A tracked build's belt stations carry no wheel part, so a track is silent until a track part has a voice of its
own.

A squeal grows with the wheel's rolling speed, which the drive spike reads as the car's, so a wheel spun where the
car stands slips unheard until the car moves.

A braked wheel is heard slipping well inside its grip, and so is a car coasting with every pedal released, until
#2276 settles it. The raycast model holds a wheel back by the whole step's brake after its tyre has pushed
(`packages/engine/src/core/vehicleWheel.ts`, `wheelStep`), so the rim a step leaves lags the ground by more than
the tyre's force answers to; it brakes a rolling car that nobody drives the same way
(`packages/deadvox/src/debug/driveSpike/raycastModel.ts`, `wheelTorques`); and the squeal rows on the tyre voices
(`packages/mods/skelly.ground-vehicles/vehicles.libsonnet`, `squeal`) start a squeal below the slip the grip
peaks at, which suited the slip they were first set against.
