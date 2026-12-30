// The engine noise looks' road: one car at its start, the dead along it facing away, a mark every ten metres and a walled
// yard at the far end. Each look's layout is this road with its own car.
const ground = 20.5;
const top = ground + 0.5;

// The road is one built slab, not surfaced ground, so the land under it is level and no step in it stops the car. All
// its numbers are metres; its blocks are half a metre.
const road = { x0: -8, x1: 92, z0: -6, z1: 8 };
const markEvery = 10;
const yardFrom = 80;
const wallHeight = 6;

const blocksAlong = (from: number, to: number) => Array.from({ length: (to - from) * 2 }, (_, i) => from + i / 2);

const surfaceAt = (x: number) => (x > 0 && x % markEvery === 0 ? 'c' : 'a');
const walled = (x: number, z: number) => x >= yardFrom && (x >= road.x1 - 0.5 || z === road.z0 || z === road.z1 - 0.5);

export const roadTemplates = (prefix: string) => {
  const rows = (cell: (x: number, z: number) => string) =>
    blocksAlong(road.z0, road.z1).map((z) =>
      blocksAlong(road.x0, road.x1)
        .map((x) => cell(x, z))
        .join(''),
    );
  return [
    {
      id: `${prefix}_road`,
      lootContext: { usage: [], tier: 'Tier1' },
      size: [(road.x1 - road.x0) * 2, wallHeight, (road.z1 - road.z0) * 2],
      palette: { a: 'asphalt', c: 'concrete', b: 'brick', '.': 'air' },
      // The lowest layer is the ground's surface block.
      layers: Array.from({ length: wallHeight }, (_, y) =>
        rows((x, z) => {
          if (y === 0) {
            return surfaceAt(x);
          }
          return walled(x, z) ? 'b' : '.';
        }),
      ),
    },
  ];
};

interface Car {
  readonly blueprint: string;
  readonly tank: string;
  readonly liquid: string;
  readonly litres: number;
  readonly removed?: readonly string[];
}

export const roadLayout = (id: string, templates: string, car: Car) => ({
  id,
  demo: true,
  authoredMarkers: false,
  lootContext: { usage: [], tier: 'Tier1' },
  bounds: { x0: -32, z0: -48, x1: 112, z1: 48 },
  ground,
  terrain: [],
  tracks: [],
  woodlands: [],
  buildings: [{ template: `${templates}_road`, position: [road.x0, ground, road.z0], rotation: 0 }],
  vehicles: [
    {
      blueprint: car.blueprint,
      placementKey: `${id}.car`,
      position: [0, top, 0],
      // Facing north puts the nose along world +x, up the road.
      facing: 'n',
      liquids: { [car.tank]: { liquid: car.liquid, volumeMicrolitres: car.litres * 1_000_000 } },
      ...(car.removed ? { removed: car.removed } : {}),
    },
  ],
  // Spawned actors face +x, away from the car. They stand off the lane, alternating sides.
  actors: [
    [12, 6],
    [20, -5],
    [30, 6],
    [45, -5],
    [65, 6],
  ].map(([x, z]) => ({ type: 'shambler', position: [x, top, z] })),
  hordes: [{ id: `${templates}_pack`, position: [55, top, -14], members: [4, 4] }],
  // Beside the driver's door, so the look's drive link takes this car's wheel.
  player: { position: [-1, top, -3], bearing: 90 },
});
