// The parts the test house's look strips share: bays drawn from cell functions along one walkway, on the test house's
// ground without its buildings, and an armed noon start.
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local layout = (import 'layouts-test-house.jsonnet').layouts[0];
local blockSize = 0.5;
// Every bay faces a walkway along the strip's north edge, so one walk east passes each in turn.
local front = 12.5;
local floorTop = 21;
local wallBlock = 'concrete';
// A template's layers from a cell function, since each bay is a repeated pattern rather than drawn art.
local draw(size, cell) = [
  [std.join('', [cell(x, y, z) for x in std.range(0, size[0] - 1)]) for z in std.range(0, size[2] - 1)]
  for y in std.range(0, size[1] - 1)
];
{
  blockSize: blockSize,
  front: front,
  floorTop: floorTop,
  // The block every bay is built of, drawn as `k`.
  wallBlock: wallBlock,
  within(value, from, to): value >= from && value <= to,
  template(id, size, palette, cell): {
    id: id,
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    size: size,
    palette: { '.': 'air', k: wallBlock } + palette,
    layers: draw(size, cell),
  },
  building(id, x): { template: id, position: [x, floorTop - blockSize, front], rotation: 0 },
  centre(originX, cellX, cellZ): [originX + cellX * blockSize, floorTop, front + cellZ * blockSize],
  // Without the test house: its lit lamp wakes any actor that sees it before the player is seen.
  site(id, fields): layout + { id: id, showroom: layout.showroom + { slots: [] } } + fields,
  // Noon, every skill at the top, a sledgehammer in hand; fists are the sledgehammer stowed.
  start(id, site): kit.fixture + {
    id: id,
    site: site,
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [
      { id: 'sledgehammer', item: 'sledgehammer', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
      { id: 'backpack', item: 'hiking_backpack', condition: 1, destination: { kind: 'worn' } },
      { id: 'spare_sledgehammer', item: 'sledgehammer', condition: 1, destination: { kind: 'pocket', parent: 'backpack', pocket: 0 } },
      { id: 'spare_bandages', item: 'bandage', count: 4, destination: { kind: 'pocket', parent: 'backpack', pocket: 1 } },
    ],
  },
}
