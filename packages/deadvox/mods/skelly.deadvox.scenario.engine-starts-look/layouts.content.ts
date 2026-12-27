// The engine starts look's fixture site: cars that each lack some of what drives them, side by side on a hardstand in
// front of the player, and a tracked fighting vehicle with one track on the open ground past them.
const ground = 20.5;
const top = ground + 0.5;
const liquid = (kind: string, litres: number) => ({ liquid: kind, volumeMicrolitres: litres * 1_000_000 });
// Facing north puts each nose along world +x, so the cars stand side by side along z with open ground ahead of them.
const parked = (blueprint: string, key: string, z: number, removed: string[] = []) => ({
  blueprint,
  placementKey: `engineStartsLook.${key}`,
  position: [0, top, z],
  facing: 'n',
  liquids: { fuel_tank: liquid('gasoline', 20) },
  ...(removed.length > 0 && { removed }),
});
const frontWheels = ['front_wheel_near', 'front_wheel_far'];

export default {
  layouts: [
    {
      id: 'engineStartsLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -32, z0: -48, x1: 96, z1: 64 },
      ground,
      terrain: [],
      tracks: [
        {
          points: [
            [-12, -2],
            [12, -2],
          ],
          width: 28,
          surface: 'asphalt',
        },
      ],
      woodlands: [],
      // Up the driver's side of the tracked vehicle: its hatch is only aimed into by someone crouched on its roof.
      buildings: [{ template: 'engine_starts_look_steps', position: [0, top, 14.5], rotation: 0 }],
      vehicles: [
        parked('hatchback', 'onItsBelly', -12, [...frontWheels, 'rear_wheel_near', 'rear_wheel_far']),
        parked('saloon', 'noGearbox', -8, ['gearbox']),
        parked('classic_4x4', 'noFrontWheels', -4, frontWheels),
        parked('classic_4x4', 'noFrontShaft', 0, [...frontWheels, 'front_prop_shaft']),
        parked('hatchback', 'oneFrontWheel', 4, ['front_wheel_near']),
        parked('hatchback', 'whole', 8),
        {
          ...parked('cv9040', 'oneTrack', 18, ['track_near']),
          liquids: { fuel_tank_near: liquid('diesel', 100) },
        },
      ],
      actors: [],
      player: { position: [-9, top, -2], bearing: 90 },
    },
  ],
};
