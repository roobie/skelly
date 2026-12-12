---
read_if:
  - you judge crowd garment fit or decide whether the torso needs separate pieces in #2568
  - you compare crowd drawing with and without equipment
---

# Outfit fit look

[Open the layered lineup](/?start-mod=skelly.deadvox.scenario.outfit-fit-look#{debug:true}).
Does a single torso shell follow the waist when the shoulders pitch forward, or does
it kick away from the hips? Compare the hunched figures with the upright ones and
inspect the crawlers close up. Walk between the rows to check the neck, shoulders,
sleeve ends, knees, soles and the gap under the pack.

- [Side of the hunch](/?start-mod=skelly.deadvox.scenario.outfit-fit-look#{debug:true,cam:[1.35,21,5,28,-15,0]})
  and [backs](/?start-mod=skelly.deadvox.scenario.outfit-fit-look#{debug:true,cam:[-10,21,0,-90,-4,0]}).
- [Exposed shoulders](/?start-mod=skelly.deadvox.scenario.outfit-fit-look#{debug:true,cam:[-2,21,0,90,-3,0]})
  and [empty-slot controls](/?start-mod=skelly.deadvox.scenario.outfit-fit-look#{debug:true,cam:[-14,21,0,90,-3,0]}).
  The baked clothes underneath are not kit. This review precedes the underwear and
  coverage bake, so note where the old surface pokes through. Armour is off.
- [In motion](/?start-mod=skelly.deadvox.scenario.outfit-fit-look#{debug:true,cam:[12,21,30,90,-4,0]}).
  Watch the approach and step aside to see the gait in profile. Reload to restart
  the crossing. These are agents, so coming close can interrupt their route.
- [Crawlers, spitter and leaper](/?start-mod=skelly.deadvox.scenario.outfit-fit-look#{debug:true,cam:[3,21,8,90,-14,0]}).
  Compare the spitter at rest with [the live encounter](/?start-mod=skelly.deadvox.scenario.outfit-fit-look#{debug:true,cam:[6,21,39,90,-7,0]}).
  Its chest sac must show through the layers, brighten before the spit and burst on
  death. Check that the eyes and drool remain readable too.

If the aim overlay is in the way, toggle `debug.melee-aim-toggle` in the debug controls.
[Turn garment drawing off](/?start-mod=skelly.deadvox.scenario.outfit-fit-look#{debug:true,crowdWear:false})
for a comparison with the same equipment and pose placement. Use the same camera,
render scale and resolution after loading in both runs. Omit `crowdWear` to turn it on.

These are figures selected from the extreme genome parameters, not measured mesh
extremes. Recheck that selection when the asset pin changes. See `lineup.content.ts`,
`subjects` and `lineup`. Each comparison repeats the same bodies and respects their
available slots, so a missing limb does not require inventing another garment.
