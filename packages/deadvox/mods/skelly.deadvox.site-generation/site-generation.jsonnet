{
  siteGeneration: [
    {
      id: 'authored',
      capability: 'authoredSite',
      activeActorRadiusMetres: 40,
      topography: {
        amplitudeMetres: 0.65,
        wavelengthMetres: 28,
        buildingMarginMetres: 5,
        roadShoulderMetres: 4,
        spawnMarginMetres: 8,
      },
      terrain: {
        minHeightMetres: 8,
        maxHeightMetres: 56,
        beachBelowMetres: 14,
        dirtDepthMetres: 2,
        featureSizeMetres: 96,
        octaves: 4,
      },
      vegetation: {
        // The classes after `woodland` and `meadow` are those Holdout's cover rules name; see
        // `packages/deadvox/docs/holdout.md`, "Land cover".
        regionProfiles: {
          woodland: { density: 0.95, edge: { wavelengthMetres: 20, variationMetres: 6 }, treeMix: ['broadleaf', 'broadleaf', 'conifer', 'young'] },
          meadow: { density: 0, treeMix: ['young'] },
          forest: { density: 1, treeMix: ['conifer', 'conifer', 'conifer', 'broadleaf'] },
          mixed_woodland: { density: 0.7, treeMix: ['broadleaf', 'broadleaf', 'broadleaf', 'conifer', 'young'] },
          scrub: { density: 0.3, treeMix: ['young', 'young', 'broadleaf'] },
          heath: { surface: 'heather', density: 0.08, treeMix: ['young', 'conifer'] },
          wetland: { surface: 'mud', density: 0.12, treeMix: ['young', 'broadleaf'] },
          rock: { surface: 'rock', density: 0.05, treeMix: ['conifer', 'young'] },
          pasture: { density: 0, treeMix: ['young'] },
          fallow: { density: 0.06, treeMix: ['young'] },
        },
        crownMarginMetres: 6,
        openDensity: 0.035,
        openTreeMix: ['young'],
        obstacleMarginMetres: 1,
        treeCellMetres: 8,
        treeJitterMetres: 1.5,
        trees: {
          trunkHalfWidthMetres: 0.25,
          branchLayer: { topDropMetres: 1, thicknessMetres: 0.5 },
          shapes: {
            broadleaf: {
              crown: { kind: 'ellipsoid', centreMetres: 5.5, radiiMetres: [3, 2, 2.5] },
              heightMetres: 5,
              branchReachMetres: 2,
            },
            conifer: {
              crown: { kind: 'cone', baseMetres: 2, topMetres: 8.5, taper: 0.38, minHalfWidthMetres: 0.25 },
              heightMetres: 8.5,
              branchReachMetres: 1,
            },
            young: {
              crown: { kind: 'ellipsoid', centreMetres: 3.25, radiiMetres: [1.5, 1.5, 1.5] },
              heightMetres: 3.25,
              branchReachMetres: 1,
            },
          },
        },
        forestHalfExtentMetres: 384,
        forestTreeMix: ['broadleaf', 'broadleaf', 'conifer', 'young'],
        forestDensityField: {
          wavelengthMetres: 128,
          seedSalt: 137,
          floor: 0.2,
          gain: 1,
          ceiling: 0.75,
        },
      },
      palette: {
        terrain: { grass: 'grass', dirt: 'dirt', rock: 'rock', sand: 'sand', water: 'water' },
        paving: 'asphalt',
        trees: { trunk: 'tree_trunk', branch: 'tree_branch', leaves: 'leaves' },
        leafLitter: 'leaf_litter',
      },
    },
  ],
}
