---
read_if:
  - you inspect the Holdout plant or workshop support frames and working clearances by eye
  - you change the roofs, axis beams or bearing walls in these templates
---

# Holdout workshop support look

Open `/?start-mod=skelly.deadvox.scenario.test-house.holdout-workshop-support-look#{debug:true}`.

The fixture starts at noon beside the Holdout power plant and workshop buildings with every skill at its top level.

## Check by eye and by play

- Look up inside the workshop hall: the deck stands on steel beams running wall to wall along the short axis, leaving the working bay free of columns. Walk around the lift and cars, including the corridor between the lift and closed rear wall. Check access to both crates and the lengthwise pit.
- In the generator shack, inspect the wall-borne beams and deck without piers. Walk from the double door to the generator and lamp, then all the way around the generator. Check that there is room to stop and work on every side; the compact footprint should not obstruct maintenance.
- Walk through each doorway and around the furnishings: the beams leave standing headroom and the entrance remains clear.
- Check that the hall and shack roofs remain intact while the buildings are loaded.
- East of the hall, inspect the collapsed comparison bay. Its two bearing walls stay intact: the bay fails because its clear span is one cell wider than the hall, not because an end was removed.

`packages/deadvox/test/buildingSupport.test.ts`, "reports support and rural eligibility for every Holdout admission candidate", proves that the templates hold on natural ground.
