---
read_if:
  - you're reviewing dead-world Continue or successor saving on a built preview
  - you're changing the dead-world look fixture or its browser harness
---

# Dead-world Continue look

Open `/?start-mod=skelly.deadvox.scenario.look-dead-world#{debug:true,save:true}` in a secure context. Start the world, let the arrival wounds kill the first character, then reload to review the saved world's new-character entry. Saving is explicit because debug links otherwise disable it.

Only the initial character is wounded; the reentry baseline stays unwounded so the successor can keep playing and saving. The authored setup lives in `packages/deadvox/mods/skelly.deadvox.scenario.look-dead-world/starts.jsonnet`, `look_dead_world`.

The start-mod link works on built previews. `packages/deadvox/test/fixtures/world-saves.ts`, `setup`, remains the development-only browser harness for preparing a checkpoint without manual entry; its fixture page is not the preview review link.
