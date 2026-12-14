---
read_if:
  - you review by eye the work sites a scenario scatters over open land
  - you add or change a work site and want to see it beside the others
---

# Work sites look

Open `/?start-mod=skelly.deadvox.scenario.buildings.work-sites-look#{debug:true}`.

Every work site stands on one walk at noon, empty, so the walk goes to judging the buildings
and nothing has to be fought. The start is on the first street's road beside the village
shop, facing east along the sites of more than one storey. The second street, behind it, holds
the one-storey sites. Each street runs small to large and opens with the buildings its sites
are judged against: the village shop for storeys, a rural garage and the workshop hall for
bulk. See `layouts.content.ts`, `streets`.

A site built in more than one wall material draws one each run; reload with another seed,
such as `#{debug:true,seed:2}`, to see another. Debug noclip reaches a roof or a top storey
without its stair.

## Sites of more than one storey

Judge these above all. On each, walk every flight up and down, then judge:

- whether the head room over the flight lets a body climb without ducking;
- whether the stair head is walled in where it meets the open, and whether every drop is
  guarded;
- whether each upper storey reads from the street as what its brief says it is.

Then, site by site:

- **Checkpoint:** the watch tower over the hut's back corner, glazed on every face. Judge
  whether the lookout sees the road both ways, and whether the barrier across the way reads as
  raised and stands clear of the hut.
- **Barrack block:** whether the dormitory upstairs has room to walk between cots and lockers,
  and whether the wash room and day room downstairs read as the camp's.
- **Building site:** the scaffold along the front, the started upper storey round an open deck
  and the hut over the stair. Judge whether it reads as work stopped mid-build, not as a ruin.
- **Supply depot and contractors' depot:** the office storey over one end of the halls. Judge
  whether the yard reads as where loads were turned and stacked, and whether the cargo truck,
  the tactical vehicle and the crane truck read as wrecks that stand on their wheels.
- **Health centre:** whether the ward upstairs reads as a ward, with screens between its beds,
  and whether the ground floor's reception, treatment rooms and pharmacy are told apart at a
  glance. The staff car in the forecourt should read as parked, not dumped.
- **Research block:** the cellar cold store under it. Judge whether the walk from the security
  lobby through decontamination to the laboratories reads as guarded, and whether the cellar
  stair is found.
- **Freight warehouse:** the mezzanine office over the back bay, its edge railed above the
  hall. Judge whether the hall reads as rising through it, and whether the roller doors read
  as carried by their lintels.

## Sites of one storey

On each, judge whether it reads as its trade from the street before a door is opened, and
whether each room has room to move and fight in. Then:

- **Aid post:** whether the treatment room reads as medical by its fittings alone.
- **Site office:** whether the plan table, the desk and the hard hats by the door read as the
  foreman's hut.
- **Fuel store:** whether the drum stacks fill the bays either side of the way in as stock and
  leave a way through.
- **Machine shop:** whether the benches and the grinder read as a working shop.
- **Materials store:** whether the roller door and the stacks read as a builder's store and not
  a garage.
- **Field station:** whether the bench laboratory reads as cleaner and better kept than a store.
- **Survey office:** whether the drawing board, the card files and the map shelf read as a
  records office rather than a home. Its stock and its surveyor are judged in
  `packages/deadvox/mods/skelly.deadvox.scenario.buildings.survey-office-look/README.md`,
  "Survey office look".
- **Goods shed:** whether the sack and pallet stacks fill the bays as stock and leave a way
  through.
- **Sawmill:** whether the saw bench and the log stacks read as a working shop.
- **Clinic:** whether the consulting and treatment rooms read as medical by their fittings alone, and
  the waiting room as public.
- **Scrap yard:** whether the wrecks, tyres and scrap read as a breaker's yard, and whether the
  4×4 stands on its wheels.
- **Metalworks:** whether the gantry and furnace read as a heavy shop.
- **Fuel depot:** whether the fuel tanks, their bund and the bowser read as a fuel yard.
- **Armoury:** whether the sandbag blast walls and the blank front read as guarded, and whether
  the walk from the guard room through the issue room to the arms store and the magazine reads
  as layered.

Last, judge whether the small, middle and large sites differ enough in bulk to tell apart at
a distance, and whether what a site holds is worth what stands in it. Who stands around a site
is the scenario's to judge; see
`packages/deadvox/mods/skelly.deadvox.scenario.holdout.destinations-look/README.md`.

Why the sites are drawn this way: `packages/deadvox/docs/building-pathway.md`,
"Worked example: work sites".
