---
read_if:
  - you add or change how a driven vehicle sounds (its engine, its tyres on the ground)
  - you decide where a vehicle's sound data lives, or what feeds it
  - you replace the drive spike's stand-in slip with the tyre model's
  - you ask why a car with a swapped engine or wheel sounds different, or why one build is silent
tags: [deadvox, adr, vehicles, audio, content]
---

# 16. Vehicle voices: synthesized live, data on the parts

**Status:** accepted; the drive spike feeds it the driveline's engine speed and a stand-in slip until #2255's tyre model supplies the real one.

## Context

A driven car is heard through its engine and through its tyres on the ground. Both change continuously with
state: engine speed and load, and each wheel's contact, rolling speed, slip and ground. The simulation measures a
wheel's contact and rolling speed and the ground under it, and the driveline measures engine speed, but nothing
measures slip yet; #2255 adds it.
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
  rolling speed, slip and ground), and `vehicleVoiceParams` maps it to synth settings without Web Audio. The drive
  spike fills it from the driveline's engine speed and a stand-in slip; the tyre stage supplies real slip, and the
  voices do not change. The mapping is pure, so its contracts are tested without a browser.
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

- **The engine is an audio worklet with a crank clock and fixed pipe resonance.** A synth whose resonances glide
  with the revs sounds like a toy: a real engine's exhaust, intake and body ring at lengths that do not change, and
  only the firing pulses follow the revs. So one crank phase drives every cylinder's pulse, shaped in crank
  degrees (sharper at idle), summed per bank into a damped feedback-delay pipe and then a shared one, with the banks'
  firing order and a per-cylinder timing, force and slow-wander spread making the half orders and the uneven
  burble; no oscillator is detuned or run at a sub-harmonic. Load shows as pulse strength, load-gated turbulence and
  intake, never as a clip on the whole mix. Off the throttle at speed the fuel is cut: airflow and a tone replace
  the firing, and backfires thin out. A gear whine is locked to the crank's order and a turbo whine follows its
  own lagging spool. The sample loop runs in an AudioWorklet because per-sample feedback delays and one clock
  cannot be built from Web Audio nodes; its model has no audio API in it
  (`packages/presentation/src/presentation/engineModel.ts`, `createEngineModel`). The body's few resonances, a
  virtual bass for small speakers on the low band only, and a cut of what no headphone plays stay Web Audio nodes
  (`packages/presentation/src/presentation/engineSynth.ts`, `EngineSynth`).
- **The voice is data, size is litres in Jsonnet.** Every number of the sound, from pulse shape to pipe damping to
  which whines a truck carries, is preset data under `EngineVoiceSchema`, so a mod changes an engine without code.
  Displacement is not a schema field: the Jsonnet preset helper derives level, body resonance and pipe lengths from
  one litres number, so a sizing rule is content that a mod can change, and the schema stays a plain description of
  a sound.
- **Tyres.** Roll noise grows with speed and with mass, heavier tyres weighting the low-mid band. Octave-band speed
  slopes after the CNOSSOS road-noise model and a track's own tones are not done; see Limits.

## Limits

The tyre voice is still one band per ground and not CNOSSOS octave bands, and a track has no tones.

A tracked build's belt stations carry no wheel part, so a track is silent until a track part has a voice of its
own. The stand-in slip is the car's side-slip and a locked wheel under the brake; it exists to give the spike's
drive something to hear.
