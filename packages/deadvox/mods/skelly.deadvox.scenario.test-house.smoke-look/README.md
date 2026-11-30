---
read_if:
  - you check smoke extinction and smoke-pass performance in a real scene
---

# Smoke look

Open the [fixture](/?start-mod=skelly.deadvox.scenario.test-house.smoke-look#{debug:true}).
It inherits the prepared fire scene and skills from
`packages/deadvox/mods/skelly.deadvox.scenario.test-house.fire-look/starts.jsonnet`.
The shared setup avoids a smoke benchmark silently diverging from the fire being reviewed.

- Walk into the burning shed on the left. Look through its smoke at the wall, fire and open sky; walk out again. Smoke should dim the view from inside as well as outside, without dimming the inventory's item pictures.
- Check that near surfaces stop the smoke path; smoke behind a wall must not darken its front. Check window panes and flames against the wall behind them: each blended surface should dim for its own distance, not the background's distance.
- Open the debug panel's **Smoke pass** block and enable **Record timings**. Walk in and out while looking across the shed. Export timings for the current resolution, then select **Full**, **Half** or **Quarter** and repeat the same walk. A resolution change clears the previous samples. Compare thin smoke edges and wall boundaries as well as cost.
- Export each run with **Export timings**. The JSON includes build, URL, resolution, drawing size, CPU submission samples and available GPU query samples. CPU time is not GPU execution time. GPU unavailable is not zero cost; the browser may lack timer-query support. The samples cover the screen march and depth-aware composite, not scene rendering or transparent-material extinction. Full-frame performance still needs checking during the walk.
- If using a magnifying optic, check the same smoke through the lens. The lens's camera must stop its path at its own surface depth too.

Use a real laptop GPU for acceptance. Software-rendered SwiftShader results are indicative only, not a laptop budget decision. The one-plane browser probe protects pixel contracts; it does not replace this scene check.
