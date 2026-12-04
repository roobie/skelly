---
read_if:
  - you're reviewing the world-name input alongside an existing saved world
  - you're changing the title naming fixture or its storage setup
---

# New-world naming look

Use `/test/fixtures/world-name.html` in a secure context. The fixture page uses this start mod and seeds a named saved world before returning to the title, so review time goes to the distinction between Continue and naming a replacement rather than creating a save. The bare start-mod link cannot supply durable browser storage.

The name field belongs to creation, not the selected save; see `packages/deadvox/docs/decisions/0002-saves.md`, "Decision". The page shares the existing storage setup in `packages/deadvox/test/fixtures/world-saves.ts`, `setup`, without opening replacement confirmation, so the new-world group remains visible beside the saved-world choices.
