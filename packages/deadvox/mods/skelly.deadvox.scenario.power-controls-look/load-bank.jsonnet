// A fixture load heavy enough that three of them ask more of the plant module than it produces, so the gauge reaches
// its overload stop and one bank is shed without the look needing a second source.
local breach = import 'tools/jsonnet/lib/furniture-breach.libsonnet';
local shape = import 'tools/jsonnet/lib/furniture-shape.libsonnet';
local socket = import 'tools/jsonnet/lib/power-socket.libsonnet';
breach.breaking(shape.colliding({
  powerDevices: [{ id: 'power_controls_load_bank', kind: 'consumer', priority: 3, demandWatts: 10000 }],
  furniture: [{
    id: 'power_controls_load_bank', name: 'Load bank', size: [1, 2, 1], color: '#7c868c', material: 'steel',
    // The casing is set back on its front, so the inlet there stands proud of it.
    power: { device: 'power_controls_load_bank', fuelLitres: 0, enabled: true, sockets: [socket.mount([0.5, 0.6, 0.12], '-z')] },
    shape: [{ position: [0, 0, 0.12], size: [1, 2, 0.88] }],
  }],
}))
