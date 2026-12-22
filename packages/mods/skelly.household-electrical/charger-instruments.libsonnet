// The battery charger's body and instruments, in modern moulded plastic. The charger lies flat and its controls face
// up (`face: '+y'`): face x runs to the viewer's left and face y to the back, so the cradle stands on the left and
// the switch, button and lamp along the front edge. Face depth is negative outward; the offset stands the face on the
// body's top, which is 0.06 of a block above the floor.
local plastic = '#3a3c3f';
local well = '#141516';
local brass = '#c8b273';
local ivory = '#d9d6cc';
local ink = '#222426';
local print = '#cfd2d6';
local red = '#c9402f';
local ledRed = '#ff5a47';
local box(position, size, color) = { position: position, size: size, color: color };
local label(text, position, size, color=print) = { text: text, position: position, size: size, color: color };
// The row of controls along the front edge, centred on this face y.
local row = -0.09;
local body = [
  { position: [0.25, 0, 0.34], size: [0.5, 0.06, 0.32] },
  // The cradle's well, its contacts and end walls: one cell lies along it.
  { position: [0.55, 0.058, 0.46], size: [0.13, 0.004, 0.08], color: well },
  { position: [0.56, 0.062, 0.49], size: [0.008, 0.01, 0.02], color: brass },
  { position: [0.672, 0.062, 0.49], size: [0.008, 0.01, 0.02], color: brass },
  { position: [0.53, 0.06, 0.45], size: [0.02, 0.012, 0.1] },
  { position: [0.68, 0.06, 0.45], size: [0.02, 0.012, 0.1] },
  // A power cable's inlet block on the side away from the cradle, clear of the controls.
  { position: [0.17, 0, 0.42], size: [0.08, 0.17, 0.16] },
];
// The one rechargeable cell, sleeved and capped, lying in the well.
local cell = [
  { position: [0.565, 0.062, 0.485], size: [0.1, 0.028, 0.03], color: '#2b5fa8' },
  { position: [0.665, 0.067, 0.495], size: [0.012, 0.018, 0.01], color: '#c9c6bc' },
];
{
  body: body,
  // An empty cradle and a held cell: the pocket takes one cell, so full is one.
  stockAppearance: { fullCount: 1, steps: [{ from: 0, shape: body }, { from: 0.5, shape: body + cell }] },
  look: {
    kind: 'charger',
    face: '+y',
    offset: [0, -0.44, 0],
    panel: [
      box([0, row, -0.003], [0.075, 0.075, 0.006], ink),
      box([-0.14, row, -0.003], [0.095, 0.075, 0.006], ink),
      box([0.13, row, -0.003], [0.03, 0.03, 0.006], ink),
      box([-0.12, 0.075, -0.002], [0.21, 0.115, 0.004], ivory),
    ],
    labels: [
      label('E', [-0.065, 0.014, -0.005], [0.018, 0.016], ink),
      label('F', [-0.175, 0.014, -0.005], [0.018, 0.016], ink),
      label('O', [-0.17, -0.145, -0.001], [0.018, 0.016]),
      label('I', [-0.11, -0.145, -0.001], [0.018, 0.016]),
      label('START', [0, -0.145, -0.001], [0.075, 0.018]),
      label('CHARGE', [0.13, -0.145, -0.001], [0.095, 0.018]),
    ],
    lamp: { position: [0.13, row, -0.009], size: [0.02, 0.02, 0.01], color: ledRed, emissive: 3, intensity: 1, radius: 2 },
    // A rocker, I on the viewer's left half and O on the right: the pressed half sits low.
    switch: {
      on: [
        box([-0.12, row, -0.009], [0.04, 0.07, 0.008], '#e8e8e8'),
        box([-0.16, row, -0.0055], [0.04, 0.07, 0.003], '#9a9da1'),
      ],
      off: [
        box([-0.12, row, -0.0055], [0.04, 0.07, 0.003], '#9a9da1'),
        box([-0.16, row, -0.009], [0.04, 0.07, 0.008], '#e8e8e8'),
      ],
    },
    // E to F across the plate's arc, as the cell fills.
    dial: {
      plate: [box([-0.12, 0.075, -0.0055], [0.2, 0.105, 0.003], ivory)],
      pivot: [-0.12, 0.035, -0.008],
      emptyDegrees: -50,
      fullDegrees: 50,
      markRadius: 0.075,
      marks: [
        { degrees: -50, size: [0.006, 0.02, 0.002], color: ink },
        { degrees: 0, size: [0.005, 0.014, 0.002], color: ink },
        { degrees: 50, size: [0.006, 0.02, 0.002], color: ink },
      ],
      pin: [box([0, 0.03, -0.002], [0.004, 0.06, 0.003], red), box([0, 0, -0.003], [0.014, 0.014, 0.004], ink)],
    },
    // The flex, in the piece's own axes about its origin cell's centre: out of the back to the cell's edge while
    // wired in, and otherwise slack with its plug lying on the floor beside the charger.
    lead: {
      plugged: [box([-0.15, -0.485, 0.32], [0.014, 0.014, 0.36], '#1b1b1b')],
      loose: [
        box([-0.15, -0.485, 0.22], [0.014, 0.014, 0.16], '#1b1b1b'),
        box([-0.05, -0.485, 0.30], [0.2, 0.014, 0.014], '#1b1b1b'),
        box([0.09, -0.48, 0.30], [0.07, 0.02, 0.04], ivory),
        box([0.135, -0.486, 0.30], [0.02, 0.006, 0.03], '#b0b0b0'),
      ],
    },
    // START sits in while a job is set and stands proud when there is none.
    latch: {
      set: [box([0, row, -0.0055], [0.06, 0.06, 0.003], red)],
      clear: [box([0, row, -0.009], [0.06, 0.06, 0.01], red)],
    },
  },
}
