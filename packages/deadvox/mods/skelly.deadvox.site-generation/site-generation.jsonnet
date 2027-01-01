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
        regionProfiles: {
          // Open fixtures must stay clear even if meadow starts growing trees.
          treeless: { density: 0, treeMix: ['young'] },
          woodland: { density: 0.95, edge: { wavelengthMetres: 20, variationMetres: 6 }, treeMix: ['broadleaf', 'broadleaf', 'conifer', 'young'] },
          meadow: { density: 0, treeMix: ['young'] },
          forest: { density: 1, treeMix: ['conifer', 'conifer', 'conifer', 'broadleaf'] },
          mixed_woodland: { density: 0.7, treeMix: ['broadleaf', 'broadleaf', 'broadleaf', 'conifer', 'young'] },
          scrub: { density: 0.3, treeMix: ['young', 'young', 'broadleaf'] },
          heath: { surface: 'heather', density: 0.08, treeMix: ['young', 'conifer'] },
          // Wet mud broken by banks of clay. Holdout draws this class beside standing water, behind the sandy shore.
          wetland: {
            surface: 'mud',
            density: 0.12,
            treeMix: ['young', 'broadleaf'],
            mix: {
              reachMetres: 5,
              fallback: 'mud',
              layers: [
                { surface: 'clay_bank', wavelengthMetres: 4, seedSalt: 21, octaves: 3, edgeAbove: 0.65, coreAbove: 0.56 },
              ],
            },
          },
          // Exposed rock is a mosaic, not a sheet: heather and loose stone in patches of a few metres over rock, the
          // heather more at the class edge than in its core, and the rock itself giving way to grass at the edge.
          // Its surfaces are the rock-edged variants, so the mosaic never reshapes the walkable ground.
          // A layer holds where its noise passes its threshold, which slides from the edge value to the core value
          // with depth; the first layer to hold wins.
          rock: {
            surface: 'rock',
            density: 0.05,
            treeMix: ['conifer', 'young'],
            mix: {
              reachMetres: 10,
              fallback: 'rock_grass',
              layers: [
                { surface: 'rock_heather', wavelengthMetres: 6, seedSalt: 9, octaves: 3, edgeAbove: 0.52, coreAbove: 0.66 },
                { surface: 'scree', wavelengthMetres: 4.5, seedSalt: 5, octaves: 4, edgeAbove: 0.56, coreAbove: 0.6 },
                { surface: 'rock', wavelengthMetres: 4.5, seedSalt: 5, octaves: 4, edgeAbove: 0.85, coreAbove: 0 },
              ],
            },
            knobs: { density: 0.4, shapes: ['tor_small', 'tor_twin', 'tor_ledge', 'tor_cluster'] },
          },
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
              branchReachMetres: 1.5,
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
        // Knobs are two to five blocks across and one to three high, steep-sided and often split by a cleft. Boxes are
        // in blocks from the centre column, y 0 the first block above the ground; the buried foot hides a slope's gap.
        knobs: {
          cellMetres: 8,
          jitterMetres: 2,
          shapes: {
            tor_small: {
              boxes: [
                { min: [-1, -1, -1], max: [1, 1, 1] },
                { min: [0, 1, 0], max: [1, 2, 1] },
              ],
            },
            tor_twin: {
              boxes: [
                { min: [-3, -1, -1], max: [-1, 2, 1] },
                { min: [0, -1, -1], max: [2, 3, 2] },
              ],
            },
            tor_ledge: {
              boxes: [
                { min: [-3, -1, -1], max: [2, 1, 1] },
                { min: [-1, 1, -1], max: [1, 2, 0] },
              ],
            },
            tor_cluster: {
              boxes: [
                { min: [-2, -1, -2], max: [0, 2, 0] },
                { min: [0, -1, -1], max: [2, 3, 1] },
                { min: [-1, -1, 1], max: [1, 1, 2] },
              ],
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
