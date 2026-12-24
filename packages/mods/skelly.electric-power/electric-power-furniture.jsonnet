local shape = import 'tools/jsonnet/lib/furniture-shape.libsonnet';
local breach = import 'tools/jsonnet/lib/furniture-breach.libsonnet';
local socket = import 'tools/jsonnet/lib/power-socket.libsonnet';
breach.breaking(shape.colliding({
  furniture: [
    // An engine on a skid under its fuel tank, the outlets on its front panel.
    {
      id: 'fuel_generator', name: 'Generator', size: [2, 2, 2], color: '#79694b', material: 'steel',
      power: { device: 'fuel_generator', fuelLitres: 20, enabled: false,
        filler: { position: [1.27, 1.85, 0.87], size: [0.26, 0.12, 0.26] },
        sockets: [socket.mount([x, 0.8, 0.12], '-z') for x in [0.65, 1.35]] },
      shape: [
        { position: [0, 0, 0.05], size: [2, 0.15, 1.9], color: '#3a3a36' },
        { position: [0.1, 0.15, 0.15], size: [1.8, 1.25, 1.7] },
        { position: [0.3, 0.45, 0.12], size: [1.4, 0.7, 0.03], color: '#5a4e38' },
        { position: [0.2, 1.4, 0.25], size: [1.6, 0.45, 1.5], color: '#8f3a2a' },
        // The filler cap, inside its `filler` pick box.
        { position: [1.3, 1.85, 0.9], size: [0.2, 0.08, 0.2], color: '#1b1b1b' },
      ],
    },
    // A cell block under a lid with its two terminals, the outlets on its face.
    {
      id: 'storage_battery', name: 'Storage battery', size: [1, 2, 1], color: '#343a45', material: 'steel',
      power: { device: 'storage_battery', fuelLitres: 0, enabled: true,
        sockets: [socket.mount([0.5, y, 0.12], '-z') for y in [0.6, 1.1]] },
      shape: [
        { position: [0.1, 0, 0.12], size: [0.8, 1.7, 0.78] },
        { position: [0.08, 1.7, 0.1], size: [0.84, 0.1, 0.82], color: '#23272e' },
        { position: [0.1, 1.45, 0.11], size: [0.8, 0.08, 0.01], color: '#c9a227' },
        { position: [0.2, 1.8, 0.4], size: [0.12, 0.08, 0.12], color: '#a8432f' },
        { position: [0.68, 1.8, 0.4], size: [0.12, 0.08, 0.12], color: '#1b1b1b' },
      ],
    },
    // A panel on four legs, its cells lined across the top; the junction box under its front edge holds the outlets.
    {
      id: 'solar_panel', name: 'Solar panel', size: [4, 1, 2], color: '#233d62', material: 'steel',
      power: { device: 'solar_panel', fuelLitres: 0, enabled: true,
        sockets: [socket.mount([x, 0.5, 0.15], '-z') for x in [1.8, 2.2]] },
      local frame = '#9aa0a6',
      shape: [
        { position: [x, 0, z], size: [0.2, 0.7, 0.2], color: '#7a7f84' }
        for x in [0.2, 3.6]
        for z in [0.2, 1.6]
      ] + [
        { position: [1.5, 0.3, 0.15], size: [1, 0.4, 0.4], color: '#2b2e33' },
        { position: [0, 0.7, 0], size: [4, 0.05, 2], color: frame },
        { position: [0.05, 0.75, 0.05], size: [3.9, 0.1, 1.9] },
      ] + [
        { position: [x - 0.01, 0.85, 0.05], size: [0.02, 0.005, 1.9], color: frame }
        for x in [1, 2, 3]
      ] + [
        { position: [0.05, 0.85, 0.99], size: [3.9, 0.005, 0.02], color: frame },
      ],
    },
    // A wall-style cabinet on the floor, its lever above the door and the outlets under it.
    {
      id: 'main_breaker', name: 'Main breaker', size: [1, 2, 1], color: '#777b80', material: 'steel',
      power: { device: 'main_breaker', fuelLitres: 0, enabled: true,
        sockets: [socket.mount([x, 0.45, 0.15], '-z') for x in [0.3, 0.7]] },
      shape: [
        { position: [0.08, 0, 0.15], size: [0.84, 1.9, 0.78] },
        { position: [0.14, 0.8, 0.11], size: [0.72, 0.9, 0.04], color: '#8a8e93' },
        { position: [0.72, 1.2, 0.08], size: [0.06, 0.25, 0.03], color: '#1b1b1b' },
        { position: [0.4, 1.74, 0.1], size: [0.2, 0.1, 0.05], color: '#a8432f' },
      ],
    },
    // A work light on a cross-foot stand, proportioned after skelly-assets' catalogue `standing_floodlight`, its lens to
    // the piece's front. Furniture is drawn from shape boxes, not models, and its glow would light the whole stand, so
    // the lens is drawn pale and the light alone shows it lit.
    {
      id: 'floodlight', name: 'Floodlight', size: [2, 4, 2], color: '#8a8f94', material: 'steel',
      power: { device: 'floodlight', fuelLitres: 0, enabled: true,
        // From just before the lens. Seen from far, so a lit one draws groups from well beyond a household lamp.
        light: { color: '#fff1d6', intensity: 60, radius: 20, seenFrom: 400, offset: [0.5, 2.62, 0.38] },
        // On a junction box clamped low on the pole.
        sockets: [socket.mount([1, 0.75, 0.9], '-z')] },
      local head = '#d9a520', local black = '#141516',
      shape: [
        { position: [0.1, 0, 0.98], size: [1.8, 0.06, 0.04] },
        { position: [0.98, 0, 0.1], size: [0.04, 0.06, 1.8] },
      ] + [
        { position: foot, size: [0.12, 0.03, 0.12], color: '#1b1b1b' }
        for foot in [[0.06, 0, 0.94], [1.82, 0, 0.94], [0.94, 0, 0.06], [0.94, 0, 1.82]]
      ] + [
        { position: [0.972, 0.06, 0.972], size: [0.056, 2.3, 0.056] },
        { position: [0.85, 0.6, 0.9], size: [0.3, 0.3, 0.2], color: black },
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
