local shape = import 'tools/jsonnet/lib/furniture-shape.libsonnet';
local breach = import 'tools/jsonnet/lib/furniture-breach.libsonnet';
breach.breaking(shape.colliding({
  furniture: [
    {
      id: 'fuel_generator', name: 'Generator', size: [2, 2, 2], color: '#79694b', material: 'steel',
      power: { device: 'fuel_generator', fuelLitres: 20, enabled: false },
    },
    {
      id: 'storage_battery', name: 'Storage battery', size: [1, 2, 1], color: '#343a45', material: 'steel',
      power: { device: 'storage_battery', fuelLitres: 0, enabled: true },
    },
    {
      id: 'solar_panel', name: 'Solar panel', size: [4, 1, 2], color: '#233d62', material: 'steel',
      power: { device: 'solar_panel', fuelLitres: 0, enabled: true },
    },
    {
      id: 'main_breaker', name: 'Main breaker', size: [1, 2, 1], color: '#777b80', material: 'steel',
      power: { device: 'main_breaker', fuelLitres: 0, enabled: true },
    },
    // A work light on a cross-foot stand, proportioned after skelly-assets' catalogue `standing_floodlight`, its lens to
    // the piece's front. Furniture is drawn from shape boxes, not models, and its glow would light the whole stand, so
    // the lens is drawn pale and the light alone shows it lit.
    {
      id: 'floodlight', name: 'Floodlight', size: [2, 4, 2], color: '#8a8f94', material: 'steel',
      power: { device: 'floodlight', fuelLitres: 0, enabled: true,
        // From just before the lens. Seen from far, so a lit one draws groups from well beyond a household lamp.
        light: { color: '#fff1d6', intensity: 60, radius: 20, seenFrom: 400, offset: [0.5, 2.62, 0.38] } },
      local head = '#d9a520', local black = '#141516',
      shape: [
        { position: [0.1, 0, 0.98], size: [1.8, 0.06, 0.04] },
        { position: [0.98, 0, 0.1], size: [0.04, 0.06, 1.8] },
      ] + [
        { position: foot, size: [0.12, 0.03, 0.12], color: '#1b1b1b' }
        for foot in [[0.06, 0, 0.94], [1.82, 0, 0.94], [0.94, 0, 0.06], [0.94, 0, 1.82]]
      ] + [
        { position: [0.972, 0.06, 0.972], size: [0.056, 2.3, 0.056] },
        { position: [0.956, 2.36, 0.956], size: [0.088, 0.08, 0.088], color: black },
        { position: [0.98, 2.44, 0.98], size: [0.04, 0.44, 0.04] },
        { position: [0.66, 2.88, 0.98], size: [0.68, 0.04, 0.04] },
        { position: [0.66, 2.92, 0.98], size: [0.03, 0.2, 0.04] },
        { position: [1.31, 2.92, 0.98], size: [0.03, 0.2, 0.04] },
        { position: [0.62, 3.06, 0.97], size: [0.04, 0.06, 0.06], color: black },
        { position: [1.34, 3.06, 0.97], size: [0.04, 0.06, 0.06], color: black },
        { position: [0.72, 2.92, 0.92], size: [0.56, 0.4, 0.18], color: head },
        { position: [0.72, 3.28, 0.88], size: [0.56, 0.04, 0.04], color: head },
        { position: [0.72, 2.92, 0.88], size: [0.56, 0.04, 0.04], color: head },
        { position: [0.76, 2.96, 0.91], size: [0.48, 0.32, 0.01], color: '#f3efe2' },
      ] + [
        { position: [0.74 + 0.074 * fin, 2.96, 1.1], size: [0.02, 0.32, 0.06], color: head }
        for fin in std.range(0, 7)
      ] + [
        { position: [0.84, 3.32, 0.97], size: [0.03, 0.08, 0.06], color: black },
        { position: [1.13, 3.32, 0.97], size: [0.03, 0.08, 0.06], color: black },
        { position: [0.84, 3.37, 0.97], size: [0.32, 0.03, 0.06], color: black },
      ],
    },
  ],
}))
