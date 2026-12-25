// The seated exit look's fixture site: the 4x4 three ways a driver stops it. One stands with its driver's side against
// a wall, which keeps its door shut; one stands on open ground; one stands at the foot of a hill, to drive onto its
// flank and stop there. A parked build stands on a levelled lot, so the hill is reached by driving.
const ground = 20.5;
const top = ground + 0.5;
// Facing north puts the nose along world +x and the 4x4's driver's seat on its lower-z side.
const parked = (key: string, x: number, z: number) => ({
  blueprint: 'classic_4x4',
  placementKey: `seatedExitLook.${key}`,
  position: [x, top, z],
  facing: 'n',
  liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 30_000_000 } },
});
const hill = { kind: 'hill', centre: [40, 0], radii: [18, 14], rise: 3 };

export default {
  layouts: [
    {
      id: 'seatedExitLook',
      demo: true,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -30, z0: -30, x1: 70, z1: 30 },
      ground,
      terrain: [hill],
      // Its face meets the blocks the 4x4 stands in on the driver's side, so no body fits between them.
      buildings: [{ template: 'seated_exit_look_wall', position: [-3, ground, -2], rotation: 0 }],
      tracks: [],
      woodlands: [],
      vehicles: [parked('againstWall', 0, 0), parked('openGround', 0, 12), parked('belowHill', 18, 0)],
      actors: [],
      // On foot facing the open-ground 4x4's driver's door, so getting in is the first thing to try.
      player: { position: [-1.4, top, 9.6], bearing: 180 },
    },
  ],
};
