// The yard where the farm works: gravel in the open ground between the barns, the plot and the house gate, laid in
// place of the land's grass. One curated patch, six metres square, is placed side by side to cover the apron and the
// lane; see `starts.content.ts`, `farm`. A cell is half a metre.
export default {
  templates: [
    {
      id: 'farm_gravel_patch',
      lootContext: { usage: [], tier: 'Tier1' },
      size: [12, 1, 12],
      palette: { g: 'gravel' },
      layers: [
        [
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
        ],
      ],
    },
  ],
};
