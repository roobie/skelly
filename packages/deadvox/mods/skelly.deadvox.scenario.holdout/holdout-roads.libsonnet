// The land's roads: one paved road through, which leaves by two sides; dirt roads from it to the home and to each
// large site's gates; and tracks out to some of the small destinations. Why a road network, and why each class climbs
// as it does: `packages/deadvox/docs/holdout.md`, "Roads".
local profiles = {
  paved: { id: 'holdout_paved_road', widthMetres: 6, surface: 'laid_asphalt' },
  dirt: { id: 'holdout_dirt_road', widthMetres: 4, surface: 'dirt' },
  track: { id: 'holdout_track', widthMetres: 2.5, surface: 'dirt' },
};
{
  profiles: profiles,
  roadProfiles: [profiles.paved, profiles.dirt, profiles.track],
  // The through road, then the dirt roads, laid before the fill so destinations stand clear of them.
  main(shelter, sites):: {
    kind: 'roads',
    id: 'roads',
    gridMetres: 4,
    roads: [
      // The paved road keeps to the gentle grade a laden car takes, and crosses the land well inside its corners.
      { id: 'paved', profile: profiles.paved.id, maxGrade: 0.1, joins: [{ kind: 'through', along: [0.25, 0.75] }] },
      { id: 'dirt', profile: profiles.dirt.id, maxGrade: 0.16, joins: [{ kind: 'ask', ask: id } for id in [shelter] + sites] },
    ],
  },
  // Tracks to some of the fill's destinations, laid after it, so they reach buildings already standing.
  tracks(fill):: {
    kind: 'roads',
    id: 'tracks',
    gridMetres: 4,
    roads: [{ id: 'tracks', profile: profiles.track.id, maxGrade: 0.25, joins: [{ kind: 'fill', ask: fill, share: 0.3 }] }],
  },
}
