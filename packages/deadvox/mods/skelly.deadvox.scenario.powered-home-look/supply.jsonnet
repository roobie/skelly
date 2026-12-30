// The thermal plant's module, cut down until the home cannot run everything at once. Its gauge shows the load, and it
// burns no fuel, so a check is never timed by a tank.
{
  powerDevices: [{
    id: 'turbo_generator', kind: 'inexhaustible', priority: 0, outputWatts: 1600,
    hum: { sound: 'plant_module_hum', radiusMetres: 30 },
  }],
}
