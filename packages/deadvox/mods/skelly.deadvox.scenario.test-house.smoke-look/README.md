---
read_if:
  - you compare generated billboard smoke with the march in a real scene on the laptop
---

# Smoke look comparison

Open the [fixture](/?start-mod=skelly.deadvox.scenario.test-house.smoke-look#{debug:true}).
It inherits the prepared fire beside spawn and skills from
`packages/deadvox/mods/skelly.deadvox.scenario.test-house.fire-look/starts.jsonnet`.
Sharing the setup keeps the two pictures tied to the same real source, not an isolated plane.

- Let the fire beside spawn build visible smoke. Billboards are the authored default. Walk into and through the burning shed on the left, then back out. Look for a ragged, moving outline and rising smoke rather than a static tinted box. Pausing should hold the motion still.
- Walk around the dark side and the fire-lit side. The smoke should catch the scene's light, not stay equally bright everywhere. Check close approaches, wall/floor contacts, window crossings and the view from inside the cloud; an empty-air view alone misses the difficult cases.
- In the debug panel's **Smoke pass** block, visit **billboards** and **march** before recording so cold shader compilation is not mistaken for steady rendering cost. Choose the march resolution there if needed. Return to the same starting place.
- Clear timings once, enable **Record timings**, and walk in and through the smoke with billboards. Return to the start, choose march, and repeat the same walk. Do not clear between paths: one bounded recorder preserves a sample window for each path. Recording holds the adaptive render scale so it does not change the workload between the walks.
- **Export timings** once after both walks. The JSON labels each sample with path, march resolution, drawing-buffer size and render scale. Frame intervals include the whole game frame; asynchronous GPU queries measure the whole draw, including hands and post effects. CPU draw samples measure submission only. Unsupported or busy GPU queries are unavailable, not zero. The interval across a path or resolution switch is omitted rather than assigned to either workload.
- Check through an optic if available, and check that inventory reference pictures and environmental reflections do not acquire the world's smoke.

BR's laptop look and exported measurements decide the renderer. Both candidates remain only for that comparison; one path merges after the verdict. Software-GPU results are not speed evidence.
