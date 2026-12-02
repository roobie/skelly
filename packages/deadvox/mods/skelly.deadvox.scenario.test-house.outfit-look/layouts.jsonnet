local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
{
  layouts: [layout + {
    id: 'testHouseOutfitLook',
    actors: [
      { type: 'shambler', position: [-11, 21, 15], outfitMix: 'fixture_outfit_empty' },
      { type: 'shambler', position: [-8, 21, 15], outfitMix: 'fixture_outfit_medical' },
      { type: 'shambler', position: [-5, 21, 15], outfitMix: 'fixture_outfit_tools' },
    ],
    player: { position: [-8, 21, 11], bearing: 180 },
    showroom: layout.showroom + { slots: [] },
  }],
}
