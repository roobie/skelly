// The small finds look's fixture site: every building Holdout's small-finds pool draws, side by side on bare ground,
// so one walk compares them. The lineup reads the pool itself, so it cannot fall out of step with what Holdout draws.
local destinations = import '../skelly.deadvox.scenario.holdout/holdout-destinations.libsonnet';
local pool = [entry for entry in destinations.pools if entry.id == 'holdout_small_finds'][0];
// Wider than the widest find, so neighbours never touch.
local spacing = 10;
{
  layouts: [{
    id: 'smallFindsLook',
    demo: true,
    lootContext: { usage: [], tier: 'Tier1' },
    bounds: { x0: -12, z0: -12, x1: spacing * std.length(pool.choices) + 12, z1: 20 },
    ground: 21,
    terrain: [],
    tracks: [],
    buildings: std.mapWithIndex(function(index, choice) {
      template: choice.ref.id, position: [spacing * index, 21, 0], rotation: 0,
    } + (if std.objectHas(choice.ref, 'style') then { style: choice.ref.style } else {}), pool.choices),
    player: { position: [3, 21.5, -4], bearing: 180 },
    actors: [],
    woodlands: [],
  }],
}
