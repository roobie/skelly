local fire = (import '../skelly.deadvox.scenario.test-house.fire-look/starts.jsonnet').starts[0];
{
  starts: [std.objectRemoveKey(fire, 'defaultForSite') + {
    id: 'smokelook', site: 'testHouseSmokeLook',
    fires: fire.fires + [{ cell: [4, 42, 30], strength: 11 }],
    smoke: [
      { cell: [x, 48, z], density: 4 }
      for x in std.range(3, 6) for z in std.range(29, 32)
    ] + [
      { cell: [x, 48, z], density: 2 }
      for x in std.range(15, 30) for z in std.range(29, 44)
    ] + [
      { cell: [x, 48, z], density: 2 }
      for x in std.range(37, 68) for z in std.range(29, 60)
    ] + [
      { cell: [-8 + dx, 43 + dy, 29 + dz], density: 3 }
      for dx in std.range(-1, 1) for dy in std.range(0, 4) for dz in std.range(-1, 1)
    ],
    kit: fire.kit + [
      { id: 'smoke_room_lamp', item: 'oil_lamp', lit: true,
        craftedLiquids: [{ liquid: 'lamp_fuel', volumeMicrolitres: 400000 }],
        destination: { kind: 'pile', pos: [5, 42, 31] } },
      { id: 'smoke_door_lamp', item: 'oil_lamp', lit: true,
        craftedLiquids: [{ liquid: 'lamp_fuel', volumeMicrolitres: 400000 }],
        destination: { kind: 'pile', pos: [5, 42, 36] } },
    ],
  }],
}
