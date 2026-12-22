// The vehicle fuel look's fixture site: a petrol car and a diesel truck parked side by side, the tester between them.
const ground = 20.5;
const top = ground + 0.5;
// Facing north puts the nose along world +x; the truck's tank is on its lower-z side, towards the tester.
const parked = (key: string, blueprint: string, z: number) => ({
  blueprint,
  placementKey: `vehicleFuelLook.${key}`,
  position: [0, top, z],
  facing: 'n',
});

export default {
  layouts: [
    {
      id: 'vehicleFuelLook',
      demo: true,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -30, z0: -30, x1: 30, z1: 30 },
      ground,
      terrain: [],
      buildings: [],
      tracks: [],
      woodlands: [],
      vehicles: [parked('petrol', 'hatchback', 0), parked('diesel', 'hoist', 3.6)],
      actors: [],
      // Facing the truck's tank.
      player: { position: [-0.35, top, 1.75], bearing: 180 },
    },
  ],
};
