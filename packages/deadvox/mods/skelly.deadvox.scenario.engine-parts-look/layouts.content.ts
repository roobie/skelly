// The engine parts look's fixture site: three field cars on a hardstand in front of the player, each short of one part
// of its engine, which lies on the ground by it.
const ground = 20.5;
const top = ground + 0.5;
// Facing north puts each nose along world +x, so the cars stand side by side along z.
const parked = (key: string, z: number, removed: string) => ({
  blueprint: 'cab_over_field_car',
  placementKey: `enginePartsLook.${key}`,
  position: [0, top, z],
  facing: 'n',
  liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 20_000_000 } },
  removed: [removed],
});

export default {
  layouts: [
    {
      id: 'enginePartsLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -32, z0: -32, x1: 64, z1: 32 },
      ground,
      terrain: [],
      tracks: [
        {
          points: [
            [-12, 0],
            [12, 0],
          ],
          width: 20,
          surface: 'asphalt',
        },
      ],
      woodlands: [],
      buildings: [],
      vehicles: [
        parked('noStarter', -5, 'starter_motor'),
        parked('noPump', 0, 'fuel_pump'),
        parked('noBelt', 5, 'drive_belt'),
      ],
      actors: [],
      player: { position: [-9, top, 0], bearing: 90 },
    },
  ],
};
