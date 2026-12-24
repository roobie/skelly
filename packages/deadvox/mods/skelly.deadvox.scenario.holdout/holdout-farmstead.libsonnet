// Holdout's large farmstead: a plot, a cart shed and two barns round a gravel yard behind a wooden fence, with a fold
// for stock. Why a large site is a compound, and why this one may be absent from a run:
// `packages/deadvox/docs/holdout.md`, "Large sites".
local perimeter = import 'holdout-perimeter.libsonnet';
local child(id, template, at, rotation) = { id: id, template: template, at: at, rotation: rotation };
// The apron before the barns and the lane along the cross barn's front, each a run of the one curated patch.
local patch(id, x, z) = child(id, 'farm_gravel_patch', [x, z], 0) + { part: 'ground' };
local gravel = [
  patch('apron_%d_%d' % [x, z], x, z)
  for x in [24, 30]
  for z in [39, 45, 51]
] + [patch('lane_%d' % x, x, 33) for x in [16, 22, 28]];
{
  ask(distance, cellMetres, occupants):: {
    kind: 'compound',
    id: 'farmstead',
    // The share of runs that have one.
    chance: 0.5,
    cellMetres: cellMetres,
    size: [64, 64],
    distance: distance,
    occupants: occupants,
    children: [
      child('plot', 'rural_plot_privy', [4, 39], 90),
      child('cart', 'rural_garage', [41, 50], 0),
      child('cross', 'cross_barn', [14, 18], 180),
      child('stock', 'stock_barn', [48, 15], 270),
      child('pen', 'farm_fence_pen', [6, 5], 0) + { part: 'feature' },
    ] + gravel + perimeter.ring('', perimeter.woodFence, [0, 0], self.size, [
      perimeter.gateAt('house_gate', 's', 3, opening=perimeter.woodGate),
      perimeter.gateAt('drove_gate', 'n', 5, opening=perimeter.woodGate),
    ]) + perimeter.ring('fold_', perimeter.woodFence, [36, 8], [24, 32], [
      perimeter.gateAt('fold_head', 'n', 1, 'perimeter', perimeter.woodGate),
      perimeter.gateAt('fold_foot', 's', 2, 'perimeter', perimeter.woodGate),
    ]),
  },
}
