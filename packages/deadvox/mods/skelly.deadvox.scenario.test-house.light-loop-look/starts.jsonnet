local many = (import '../skelly.deadvox.scenario.test-house.lamp-cube-many/starts.jsonnet').starts[0];
{
  starts: [many + {
    id: 'lightlooplook', site: 'testHouseLightLoopLook',
    kit: many.kit + [
      { id: 'floorgun', item: 'pump_shotgun', condition: 1, destination: { kind: 'pile', pos: [5, 42, -38] } },
      { id: 'floorblade', item: 'machete', destination: { kind: 'pile', pos: [4, 42, -36] } },
      { id: 'floorrag', item: 'rag', destination: { kind: 'pile', pos: [6, 42, -40] } },
      { id: 'floorplate', item: 'sheet_metal', destination: { kind: 'pile', pos: [3, 42, -38] } },
    ],
  }],
}
