local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
{
  layouts: [layout + {
    id: 'testHouseDressedCorpses',
    buildings: [building for building in layout.buildings if building.template == 'test_house_showroom'],
    player: { position: [-10.5, 21.5, -1], bearing: 90 },
    showroom: layout.showroom + {
      capacity: 3,
      slots: [
        {
          furniture: 'dead_officer_body',
          placement: { position: [-11.5, 21.5, 0.5], facing: 'n' },
          items: [{ item: 'bandage', count: 1 }],
        },
        {
          furniture: 'dressed_corpses_fixture_researcher',
          placement: { position: [-8.5, 21.5, 0.5], facing: 'n' },
          items: [{ item: 'bandage', count: 1 }],
        },
        {
          furniture: 'dressed_corpses_fixture_soldier',
          placement: { position: [-11.5, 21.5, -2], facing: 'n' },
          items: [{ item: 'bandage', count: 1 }],
        },
      ],
    },
  }],
}
