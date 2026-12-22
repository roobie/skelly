// A fixture load that outranks a charger and asks half of what the plant module produces, so two banks use all of it:
// a third bank and the charger are then shed, unless a storage battery holding energy carries them.
local breach = import 'tools/jsonnet/lib/furniture-breach.libsonnet';
local shape = import 'tools/jsonnet/lib/furniture-shape.libsonnet';
breach.breaking(shape.colliding({
  powerDevices: [{ id: 'charger_look_load_bank', kind: 'consumer', priority: 1, demandWatts: 12500 }],
  furniture: [{
    id: 'charger_look_load_bank', name: 'Load bank', size: [1, 2, 1], color: '#7c868c', material: 'steel',
    power: { device: 'charger_look_load_bank', fuelLitres: 0, enabled: true },
  }],
}))
