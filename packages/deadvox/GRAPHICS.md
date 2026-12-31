---
read_if:
  - you're changing procedural surface weathering or building appearance
  - you're changing the solar-phase look, the kinds of cloud the sky draws, flashlight daylight adaptation, beam shape or spill, how lights switch on and off, or evaluating renderer performance or a look change it makes
  - you're changing sun shadow occlusion in interiors or underground
  - you're changing how models reflect the sky, how metal draws or when the sky's reflection is rebaked
  - you're changing wide ambient occlusion or its interaction with skylight
  - you're changing shared graphics-policy ownership or per-machine graphics settings, or evaluating GPU quality trials
  - you're adding or evaluating GPU quality options, including cached surface noise and its comparison against the arithmetic shader
  - you're interpreting or changing debug draw submission counters
  - you're changing crowd pose texture transfers
  - you're changing shader warm-up, first-frame GPU readiness or the point-light shader loop
  - you're adding a material map, a shadow slot or a lighting data texture to lit shaders, or a world fails to load over texture units
  - you're changing fabric shader sharing or rubber bump shading
  - you're changing held or worn model invalidation or material lifetime
  - you're changing how vehicle bodies reflect the sky, their clear coats or the option that switches them
---

# Deadvox graphics

The graphics direction is driven by atmosphere and readability, not realism. The detailed rationale for the look is in [DESIGN.md](DESIGN.md#a-world-that-feels-real); visual debugging guidance is in [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

## Look decisions

Content owns the default look, so a mod can change it and the code holds no copy; every part stays tunable through URL parameters and the debug panel. See `packages/mods/skelly.graphics/look.jsonnet`, `core`, and `packages/mods/skelly.weathering/weathering.jsonnet`, `proper`.

Tone mapping follows the solar cycle by default, which gives daylight a natural palette while retaining depth in darkness. Basing it on a location's mood is #1777. Weathering adds render-only age without replacing material identity; named profiles let authored scenes vary it. See `packages/presentation/src/render/autoTone.ts`.

At night the main light comes from the drawn moon, not from the sun's bearing below the horizon, because shadows and cloud linings that point away from the moon in the sky read as wrong. One direction rule places the moon for both the dome and the light, so the two cannot disagree, and the light blends from the sun's side to the moon's by the drawn moon's brightness, so it swings across through twilight without a jump. Both sides are raised to the cycle's lowest light height, so the light never grazes the ground. See `packages/engine/src/core/sky.ts`, `moonDirection` and `skyAt`.

The night stays clearly night but light enough that roofs and the skyline read as silhouettes under the moon, because a moon that lights nothing promises light the world never gets. The moon is drawn small and textured so it reads as a moon rather than a second sun. The moon and the stars wash out by the sun's height, not only through the blend between looks, because a linear blend leaves a bright disc and stars on a greying dawn sky; they are gone by full dawn. See `packages/engine/src/core/sky.ts`, `nightSkyShare`, and `packages/presentation/src/render/skyDome.ts`, `moonFace`.

Distance fog, the clear background and height mist share the camera's diffuse sky visibility so they cannot glow where the sky cannot reach. Use the interior field's spatial interpolation rather than a separate transition, keeping doorway changes aligned with surface lighting, which samples the same field. See `packages/presentation/src/render/playView.ts`, `prepareLighting`; `packages/presentation/src/render/sky.ts`, `applySky`; and `packages/presentation/src/render/mood.ts`, `Mood.setSky`.

Models reflect the sky, because metal with nothing to reflect draws near black. The reflection is baked from the dome alone, never the world, so it stands for open sky, and sky exposure dims it per surface as it dims the hemisphere light, so metal does not glow indoors. Below the horizon, blending in just above it, the bake shows the hemisphere light's ground term, its ground colour at its intensity, not the fog, so metal facing down is no brighter than the light's underside and does not look lit from below at night. Held pieces take it the same way, per surface where they stand: they share the world's materials, so a camera exposure on top would dim them twice, and a piece picked up must look as it did on the floor. See `packages/presentation/src/render/hands.ts`, `HeldItems`. It is reflection only: the hemisphere light already owns the diffuse sky, and the environment would light every surface twice. A bake is too costly for every frame, so it is redone once the drawn sky has moved past a content threshold since the last bake; measuring the change rather than baking at set hours keeps it close behind a fast twilight without rebaking a still noon.

The sun's direction counts only while the sun is up or its glow is drawn: the wide glow lights the twilight sky from below the horizon, so dusk and dawn follow the sun, while the night, with no glow and a sun disc under the fog, does not rebake as the sun keeps moving. The moon and the main light that follows it at night do not count either, so the reflection can hold a moon and a cloud lining well behind the drawn ones: night lighting is dim and the shipped materials are matte, so the stale bake does not show, and a night of moon-driven bakes would buy nothing visible. Rebaking for the moon waits on #1649, which says when it is due.

Bakes are also spaced by a content interval of real seconds, so a fast-forwarded clock cannot bake every frame.

The shipped fair sky is the layered kind of cloud, as judged by eye, while a cloudy sky shows the scatter kind: heaped fair-to-cloudy cloud is broken and lumpy, and overcast and rain return to the layered deck. A change of kind crossfades the two kinds' opacity rather than morphing one into the other, because they share no shape to morph; a kind with no share is skipped, so a sky of one kind pays only for that kind. See `packages/presentation/src/render/skyDome.ts`, `createSkyDome`, and `packages/engine/src/core/weather.ts`, `skyInWeather`.

Clouds bake as they stand, since their drift between bakes does not show in a blurred reflection. See `packages/presentation/src/render/skyEnvironment.ts`, `createSkyEnvironment`, and `packages/deadvox/docs/content.md`, "Day cycle".

A flashlight beam fades in full daylight because its pool is not worth drawing or shadowing against the sun. Adapt its strength to the actual sky where the beam lands, not where the player stands, so a lit player can still illuminate a dark doorway. Keep furniture occlusion in that sky query: unlike ceiling fixtures, beams cast furniture shadows, and ignoring closed doors or hatches suppresses the beam in rooms they shelter. See `packages/presentation/src/render/skylight.ts`, `Skylight`, and `packages/presentation/src/render/flashlight.ts`, `flashlightDaylightScale`.

A powered ceiling fixture's light on a surface fades by that surface's sky exposure, because walking across sunlight must not change how a room is lit. That exposure leaves furniture out: glows cast no furniture shadows, so fading by furniture-blocked sky would light the wall behind a workbench brighter than the open wall beside it. See `packages/engine/src/core/skylight.ts`, "SkyVolume". The held-item scene draws with the world's patches, so it fades a fixture per surface as well. Only the fallback without a skylight has no per-surface sky exposure to fade by, so there the camera's daylight scale stands in. See `packages/presentation/src/render/skylight.ts`, `itemLights`, and `packages/presentation/src/render/lightPool.ts`, `LightPoolContext`.

The number of fixtures drawn at once is content, because rooms such as the test house's garage need every strip light lit together. Raising it accepts more per-pixel light work on every lit surface, and any fixed number can be exceeded again by a busier room, so the nearest fixtures win when that happens. See `packages/engine/src/core/schema/senses.ts`, `renderedFixtureLimit`.

Item light content owns focused-cone brightness, reach, shape and decay so authors can tune different kinds of beam without renderer constants. Spill is optional: omit it, or author it with `enabled` false, for the exact plain cone with an unwidened shadow camera. Base battery beams author a dim spill switched off, because the plain cone is the look the game ships with; the tunables stay in content so a mod can turn it on. Blend both lobes in one spot and widen its shadow camera so spill cannot bypass occluders or require another shadow pass. Install the spill shader before warm-up and express plain beams through neutral uniforms, so both existing and later-created materials use one program without switch-on recompilation or stale variants. See `packages/engine/src/core/schema.ts`, `BeamSpillSchema`, `tools/jsonnet/lib/lights.libsonnet`, `batteryBeam`, and `packages/presentation/src/render/flashlight.ts`, `Flashlight`.

Light intensities are physical values authored independent of the camera's exposure. A light tuned to offset a global exposure breaks when that exposure changes, so retune the light, never the exposure, when a light reads wrong.

Every budgeted item lamp keeps its own cube shadow, so doors and walls block each one. A shared atlas, a short voxel ray, contact occlusion alone, or a cube for only the nearest lamp plus contact occlusion were each tried: under software rendering none was clearly faster, and the first three let a lamp beyond a shut door light the wall, while the hybrid blocks only for its one chosen lamp. Do not swap in a cheaper approach without a real-GPU comparison and an operator ruling on the leak. See `packages/presentation/src/render/lightPool.ts`, `LightPool`.

Switching a light on or off, or dimming it, changes only uniforms, never which lights exist or cast shadows. three.js keys every lit program on the light and shadow-caster counts, so a changed count rebuilds the program of every visible lit material that warm-up did not compile for it, including those created after warm-up such as held items and mobs, and stalls the frame for up to seconds. Carried point lights are a fixed pool with zero intensity when unused, and every beam casts while beam shadows are on. While it is off or faint its depth pass is skipped and its shadow strength is zero, so a map it no longer refreshes cannot leave stale shadows and a faint beam looks the same whatever it did before. See `packages/presentation/src/render/lightPool.ts`, `LightPool`, `packages/presentation/src/render/flashlight.ts`, `Flashlight.shadowsAllowed`, and `packages/presentation/src/render/shadows.ts`, `beamMapDue`.

Keep shader work behind the loading mask, not play frames: smooth play is worth a longer loading screen. Warm the prepared scene because its lighting and geometry select the programs the first draw needs. Material patches must precede compilation because a patch joins the program key; stand-ins cover models that arrive later because colour and finish uniforms share a program. See `packages/presentation/PROJECT.md`, "GPU readiness", `packages/presentation/src/render/mood.ts`, `Mood.warmUp`, and `packages/presentation/src/render/modelMaterials.ts`, `modelMaterialWarmUp`.

Point lights are lit in one runtime loop, not three's copy of the light body per pool slot, because compiling those copies in every lit program dominated first-world load. The loop must keep each slot's lighting rules, so slot-aligned data such as reach, capsule shadows and the daylight fade keeps its meaning; it does not promise pixel-identical output to the unrolled body. If the loop costs too many frames on the reference laptop, the reserve is to move capsule evaluation out of the light body (#2158). See `packages/presentation/src/render/pointLightLoop.ts`, `withPointSlotTerm`.

Retune beam intensity and decay against three targets. A mid-grey surface at 10 m stays readable. Close surfaces stay under the bloom clip and the ACES shoulder, where a bright warm colour skews towards orange. Brightness varies by under 2x between 0.5 m and 2 m, where plain inverse-distance falloff varies 4x. The near-field offset makes the last two hold while keeping the reach, so a lower offset needs a lower intensity and a higher one allows more. See `packages/mods/skelly.senses/senses.jsonnet`, `nearFieldMetres`, and `test/lightFalloff.test.ts`, which checks the close-up variation.

Use `torchspill:true` in the URL hash to turn on authored spill that content leaves disabled, and `torchspill:false` to force the plain cone, without enabling debug mode. This render-only override neither invents absent spill nor changes simulation awareness. See `packages/presentation/src/render/playView.ts`, `createPlayView`. Handheld, head-mounted and weapon-mounted beams share this path; a mounted light takes its lens from the held weapon's model. See `packages/presentation/src/render/flashlightCone.ts`, `withFlashlightSpill`.

Post-processing and shadows support the intended mood. Compare the same workload on a real GPU before claiming a performance win; SwiftShader cannot establish reference-GPU cost. Keep image changes separate from waste removal so visual quality remains an operator decision. See `src/bench/post.ts`, `benchDraw`.

Tone mapping, display transfer and colour grading share a fullscreen draw because storing and sampling an intermediate display-space image adds GPU work without adding an effect. Grade remains after tone mapping and transfer so its controls keep their display-referred meaning; bloom stays before them in linear light. See `packages/presentation/src/render/moodOutput.ts`, `createMoodOutputPass`, and `packages/presentation/src/render/mood.ts`, `Mood`.

A performance change may alter the default look only slightly, and each such change needs the operator's by-eye approval of a before/after comparison (`docs/PROCESS.md`, "Reviews by eye and by play"): a person's eye, not a metric, judges whether a change is small, so a measured cost reduction alone never authorizes it. Reduce scene resolution rather than canvas resolution so DOM/HUD readability and display-space film stay independent of scene sharpness. Resolution policy must not depend on enabling post effects. Always draw the world and hands through the post target, even with effects off: the post pass costs little on the reference integrated GPU, while one output path avoids duplicate material programs and a separate scaling path dependent on three's internals. Render scale belongs to that target. See `packages/presentation/src/render/mood.ts`, `Mood.setRenderScale`, `Mood.setBloomScale` and `Mood.warmUp`.

Edge smoothing is a player setting because it costs a measurable slice of GPU time on every frame, the single largest share of the post chain's own cost, and a weak GPU should be able to trade it for frame time. It ships at the smoothest choice so nobody's image changes unasked; a content change can move the default later. Content lists the choices, so a mod can offer others. A choice takes effect on the next load because the post target's sample count is fixed at creation. See `packages/engine/src/core/graphics.ts`, `GRAPHICS_KNOBS`, and `packages/presentation/src/presentation/engine.ts`, `createEngine`.

Coarser surface detail can retain weathering and camouflage while changing their appearance, so it is a visual choice rather than equivalent-image waste removal. World anchoring still matters for continuity across faces and chunks; changing detail does not justify changing geometry or shadow-caster visibility. See `packages/presentation/src/render/chunks.ts`, `ChunkMeshes.setCoarseWeathering` and `ChunkMeshes.setFastCamo`, and `packages/presentation/src/render/surfacePatterns.ts`, `camoColor`. Smaller sun maps keep biases and grid snapping tied to their actual texel size to avoid trading raster cost for acne or unstable edges; see `packages/presentation/src/render/shadows.ts`, `Shadows.setSmallSunMap`.

Cached surface noise exchanges repeated arithmetic hashes for a filtered, repeating lattice. The cell coordinates and smoothing keep world anchoring, but CPU float evaluation, byte quantization and hardware filtering do not promise the arithmetic shader's exact image. It is on by default because it cuts chunk fragment cost substantially while its image differs from the arithmetic shader only imperceptibly, which was approved by eye. The option stays so a player or a look review can compare against the arithmetic path. See `packages/presentation/src/render/surfaceNoise.ts`, `createSurfaceNoise`; `packages/presentation/src/render/surfacePatterns.ts`, `SURFACE_PATTERN_GLSL`; and `packages/engine/src/core/graphics.ts`, `GRAPHICS_KNOBS`.

Sun shadows must block buried rooms even when a thick solid's sun-facing surface lies outside the bounded shadow map. Retain its interior-facing surface as an occluder too, without dropping the entry faces that prevent PCF leaks at joined interior corners. See `packages/presentation/src/render/shadows.ts`, `Shadows.drawMaps`, and `test/browser/underground-sun.ts`, `undergroundSunProof`.

Wide ambient occlusion darkens indirect light according to enclosure, while direct sun and flashlight lighting remain separate. The mesher's corner AO remains unchanged. Weathering changes rendering only; building-geometry changes are tracked separately by #396. See `packages/engine/src/core/occlusion.ts` and `packages/presentation/src/render/chunks.ts`, `chunkMaterial`.

## Fabric grain

All fabric kinds share a shader program for otherwise equivalent materials so fewer programs
compile before the world is ready. Under uniform kind selection the GPU compiler may evaluate
rubber's noise-to-normal differences differently from a per-kind program, so its bump shading
can differ slightly. That difference is accepted because it changes looks only, not simulation,
content values, saves or interaction geometry. Do not retain a separate rubber program merely
to preserve its pixels. See `packages/presentation/src/render/fabricGrain.ts`, `fabricGrain`,
and `packages/presentation/src/render/modelMaterials.ts`, `modelMaterialWarmUp`.

## Material lifetime

Inventory activity is not necessarily a visible change: a battery draining or an unrelated item moving must not discard the held figure's or visor's materials. Disposing the last material using a program releases it, so rebuilding an unchanged display can compile shaders every frame even while the resident program count stays flat. Keep display invalidation tied to the appearance it owns; see `packages/presentation/src/render/actorAnimator.ts`, `ActorAnimator.sync`, `packages/presentation/src/render/itemLook.ts`, `itemLook`, and `packages/presentation/src/render/hands.ts`, `HeldItems.update`.

## Graphics policy

Keep graphics defaults and permitted choices in shared content, while the player owns the
choice for their machine: a content pack cannot know their GPU. Player choices must win over
content defaults, and no link sets them; see `docs/decisions/0006-url-mods-and-hash-state.md`,
"Decision". Explicit false values are choices, not absence. See `packages/mods/skelly.graphics/graphics.jsonnet`,
`packages/engine/src/core/graphics.ts`, `resolveGraphics`, and `packages/presentation/src/presentation/graphicsSettings.ts`.

The smaller sun map remains an off-by-default player graphics choice, so the default look keeps
full-map quality. Sun-shadow reach and its debug cycle are graphics content because they tune the
look; a new reach needs another look review. See `packages/mods/skelly.graphics/graphics.jsonnet`,
`sunShadow`, and `packages/engine/src/core/mood.ts`, `defaultShadows`.

Benchmarks isolate machine preferences so saved choices cannot silently change a comparison
workload. Scene scale stays fixed at the content default because GPU-dependent adaptation would
change the pixel workload during a run. The full-post workload keeps an independent look so
visual-policy changes cannot redefine it. The bench has no night-vision or flare-source workload:
those switches had no home, and one that is needed comes back as a mod. Content-owned benchmark
weathering lets mods choose that workload without changing benchmark logic. See
`packages/presentation/src/presentation/engine.ts`, `createEngine`, `packages/presentation/src/presentation/graphicsControls.ts`, `GraphicsControls`,
and `src/bench/post.ts`, `benchDraw` and `applyBenchWeathering`.

Automatic scene resolution applies with or without post effects, because choosing the plain
look must not disable the machine's quality trade. It follows GPU execution cost rather than
frame intervals: reducing pixels cannot fix simulation work, browser scheduling or a slow display. Windowed measurements
and a dead band suppress transient spikes and visible pumping; recovery reserves headroom for
the next size instead of immediately undoing a reduction. Unsupported GPU timing leaves the
content default intact. An explicit player scene-scale choice suspends adaptation;
clearing a player choice returns ownership to content. See `packages/presentation/src/render/adaptiveScale.ts`,
`AdaptiveScale`, `packages/presentation/src/render/gpuFrameTime.ts`, `GpuFrameTime`, and
`packages/presentation/src/render/mood.ts`, `Mood.recordGpuTime`. Tone mapping and display transfer belong only
in the output pass, so scaling cannot apply either twice. Abandon post targets when a WebGL context is
lost: the context has already freed their GPU storage, while disposal would try to delete dead
handles. Rebuilding after restoration also prevents stale disposal listeners from deleting old
handles on the first resolution change. See
`packages/presentation/src/render/mood.ts`, `Mood.releaseComposer`.

Persist only explicit player choices, not resolved defaults or debug overrides, so a mod's
policy can change without stale defaults becoming machine preferences. Validate stored
choices against the effective content policy before using them; unavailable storage must
not prevent play. See `packages/engine/src/core/graphics.ts`, `validGraphicsSettings`.

Graphics options are meta controls because hardware preferences are not character knowledge.
Clearing a preference returns ownership to content rather than saving its resolved default.
Debug overrides remain separate from preferences, and unrelated look changes must not promote
player or mod values into the URL. See `packages/presentation/src/ui/graphicsOptions.ts`, `renderGraphicsOptions`,
`packages/presentation/src/presentation/graphicsControls.ts`, `GraphicsControls`, and `src/debug/lookUrl.ts`, `writeLookParams`.

## Vehicle finishes

The sky reflection every model takes is spread by the paint's own roughness, so it brightens a vehicle body without making it read as glossy paint. The option gives vehicles, and nothing else, a clear coat that mirrors the sky over the paint, for these reasons:

- The reflection sits on the finished copies' own map, which takes the place of the scene's sky reflection on them alone; a change to the scene's reflection reaches every model and every building.
- Vehicles draw finished copies and models keep their shared originals, because the same model material also draws in hands, piles and the item viewer, and because off has to draw exactly what the game drew without the option.
- Only the coat reflects: with the option on, a finished part drops the base layer's sky reflection that every model takes, and the coat's reflection replaces it. The hemisphere light is already the ambient term on these materials, and the rough layer under a coat spreads whatever it reflects evenly over the panel, so a reflection there as well reads as a pale film on the paint and lightens parts that were never glossy.
- The coat's reflectance at grazing angles is capped below the physical limit, in content at `packages/engine/src/core/schema/graphics.ts`, `coatGrazing`. A voxel panel is flat, with no curve to break up what it mirrors, so a full Fresnel swaps the paint on a roof for one even sky colour, which reads as frost.
- The map is drawn from the sky's colours rather than taken from the scene's sky bake, so it can carry the horizon band below. It stays behind `packages/presentation/src/render/skyReflection.ts`, `ReflectionMap`, so the world-following map of #1542 can take its place.
- The sky's colours are display colours, so the map rescales them to the hemisphere light's brightness; otherwise a reflection outshines what the same sky lights. See `packages/presentation/src/render/skyReflection.ts`, `GradientTuning`.
- The map's horizon stands brighter than the rest of it. A flat panel sees a narrow range of directions, so an even map only tints it; the bright band is what moves across a body as a sheen.
- The map follows the time of day by redrawing only when the sky has drifted visibly, because a redraw every frame is cost with nothing to see.
- Reflections dim per fragment by the same sky visibility that dims ambient light, so a car in a garage does not mirror a sky it cannot see.
- A coat is finish content because how glossy a paint is belongs with the paint. A coat carries its own metalness: the older finishes raised metalness to stand in for gloss, and under a real coat that stand-in would tint the highlight. Glass carries a coat too, so that windows reflect.
- The finished programs compile in the scene's warm-up even with the option off, so switching it during play does not stall.

## Fragment sampler budget

No fragment shader may read more samplers than WebGL 2 guarantees every device (`packages/deadvox/test/browser/sampler-budget.mjs`, `GUARANTEED_FRAGMENT_SAMPLERS`), counting array sizes. A desktop or software renderer usually offers more, so a program over the guarantee works on the runner and then fails to link on a narrower device, where no world loads (#2820). The browser guard therefore counts every linked program's samplers instead of trusting a successful link; see `packages/deadvox/test/browser/sampler-budget.mjs`, `auditSamplers`.

Lit materials sit closest to the budget, because every lamp's shadow cube, both beams, the sun, the sky environment and the material's own maps add to the lighting data. So lighting data that shares a format, a filter and an upload rhythm shares one texture: see `packages/presentation/src/render/capsuleShadows.ts`, `capsuleLayout`, and `packages/presentation/src/render/skylight.ts`, `regionIndex`. Roof heights, the sky volume and the reach grid stay apart, because packing them would couple unrelated uploads or change how they interpolate. A new map, shadow slot or lighting texture has to fit the same budget, on every GPU alike: a second layout for weak devices would be another rendering path to keep tested.

## Performance diagnostics

Crowd pose transfers must supply only changed texel views: browser IPC can copy skipped
texels too, so selecting a small destination rectangle from a large source view does not
bound transfer cost. Shadow and colour passes must consume the same uploaded pose without
repeating the transfer. See `packages/presentation/src/render/poseTextureUpdates.ts`, `PoseTextureUpdates.upload`,
and `packages/presentation/src/render/playView.ts`, `createPlayView`.

Debug-only whole-frame CPU submission counters distinguish batching growth from drawing-buffer pixel load alongside frame-time percentiles. Repeated geometry submissions count again; these are not unique geometry counts or GPU timings. GPU cost requires asynchronous timing probes on real hardware. See `packages/presentation/src/render/drawCounters.ts`, `DrawCounters`, for frame-scoped collection; `src/debug/index.ts`, `readoutTemplate`, and `src/debug/lookDump.ts`, `lookDump`, for the readout and dump.

## Unresolved constraints

- Sun-shadow rendering and flashlight falloff rely on three.js internals; a three.js upgrade must fail loudly, not change them silently.
- Wide occlusion is tuned by eye on limited indoor scenes. Recheck its strength whenever it or skylight changes.
- Debug-only look controls must move before their reserved gameplay inputs are bound.
