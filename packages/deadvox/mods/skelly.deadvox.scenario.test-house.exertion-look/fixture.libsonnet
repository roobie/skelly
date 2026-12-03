local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local base = import 'packages/mods/skelly.body/body.jsonnet';
local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local magazine = (import 'packages/skelly-assets/built/skelly.firearms/gungen/magazine_stanag_30.model.json').gun;
function(worn)
  local suffix = if worn then 'worn' else 'normal';
  local site = 'testHouseExertion' + (if worn then 'Worn' else 'Normal');
  {
    templates: [{
      id: 'exertion_runway_' + suffix,
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [48, 1, 6], palette: { f: 'plank_floor' },
      layers: [[
        'ffffffffffffffffffffffffffffffffffffffffffffffff',
        'ffffffffffffffffffffffffffffffffffffffffffffffff',
        'ffffffffffffffffffffffffffffffffffffffffffffffff',
        'ffffffffffffffffffffffffffffffffffffffffffffffff',
        'ffffffffffffffffffffffffffffffffffffffffffffffff',
        'ffffffffffffffffffffffffffffffffffffffffffffffff',
      ]],
    }],
    pools: [base.pools[0] + { maximum: 200 }],
    body: [base.body[0] + {
      needs+: { spawn: { calories: 80, hydration: 80, fatigue: if worn then 120 else 0 } },
    }],
    layouts: [layout + {
      id: site,
      buildings: layout.buildings + [{ template: 'exertion_runway_' + suffix, position: [-35, 20.5, 14], rotation: 0 }],
      player: { position: [-10.5, 21, 16], bearing: 270 },
      showroom: layout.showroom + {
        row: [-12, 21, 15], facing: 'n',
        slots: [{ furniture: 'crate', items: [{ item: 'baseball_bat', count: 1 }] }],
      },
    }],
    starts: [kit.fixture + {
      id: 'exertion' + suffix, site: site,
      startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
      kit+: [
        { id: 'rifle', item: 'rifle_assault', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
        { id: 'magazine', item: 'magazine_stanag_30', cartridges: std.repeat(['cartridge_5_d_56x45'], magazine.capacity), destination: { kind: 'slot', parent: 'rifle', slot: 'magazine' } },
      ],
    }],
  }
