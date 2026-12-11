local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
{
  layouts: [layout + {
    id: 'testHouseOutfitLook',
    buildings: layout.buildings + [{
      template: 'test_house_path', position: [-17, 20.5, 15], rotation: 0, outfitMix: 'fixture_outfit_tools',
    }],
    population: {
      defaultOutfitMix: 'fixture_outfit_medical',
      areas: [{ bounds: { x0: -6, z0: 14, x1: -4, z1: 16 }, bottom: 20, top: 22, outfitMix: 'fixture_outfit_area' }],
    },
    actors: [
      { type: 'outfit_look_shambler', position: [-11, 21, 15], outfitMix: 'fixture_outfit_empty' },
      { type: 'outfit_look_shambler', position: [-14, 21, 15] },
      { type: 'outfit_look_shambler', position: [-5, 21, 15] },
      { type: 'outfit_look_shambler', position: [-2, 21, 15] },
    ],
    // A few members show the horde's creation-site outfit without swarming the neighbours before they are checked.
    hordes: [{ id: 'outfit', position: [2, 21, 15], members: [3, 3] }],
    // Far enough back that every neighbour and the horde are in view at the start.
    player: { position: [-6, 21, 6], bearing: 180 },
    showroom: layout.showroom + { slots: [] },
  }],
}
