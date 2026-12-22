import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import enemies from '../skelly.deadvox.actors/enemies.json' with { type: 'json' };

const site = 'siren_look';
const lootContext = { usage: ['Residential'], tier: 'Tier1' };
const shambler = enemies.actors.find(({ id }) => id === 'shambler')!;

export default {
  // Keep the walk home from attracting the group without changing its hearing of world sources.
  actors: [
    {
      ...shambler,
      agent: {
        ...shambler.agent,
        sight: 0.01,
        nightSight: 0.01,
        hearingRange: { walk: 0.01, jog: 0.01, sprint: 0.01 },
      },
    },
  ],
  templates: [
    {
      id: 'siren_look_decoy',
      size: [1, 4, 2],
      lootContext,
      palette: {
        '=': 'concrete',
        '.': 'air',
        S: { furniture: 'siren', fixed: true },
        X: { furniture: 'switch_box' },
      },
      // The box stands on the player's side of the siren, and is loose so its carried end can be looked at.
      layers: [
        ['=', '='],
        ['S', 'X'],
        ['S', '.'],
        ['S', '.'],
      ],
    },
    {
      id: 'siren_look_home',
      size: [6, 3, 2],
      lootContext,
      palette: {
        '=': 'concrete',
        '.': 'air',
        B: { furniture: 'main_breaker', fixed: true },
        P: { furniture: 'solar_panel', fixed: true },
      },
      layers: [
        ['======', '======'],
        ['B.PPPP', '..PPPP'],
        ['B.....', '......'],
      ],
    },
  ],
  layouts: [
    {
      id: site,
      bounds: { x0: -32, z0: -48, x1: 48, z1: 32 },
      ground: 21,
      terrain: [],
      woodlands: [],
      tracks: [],
      actors: [],
      lootContext,
      buildings: [
        { template: 'siren_look_decoy', position: [0, 21, -14], rotation: 0 },
        { template: 'siren_look_home', position: [0, 21, 0], rotation: 0 },
      ],
      hordes: [{ id: 'siren_look_group', position: [12, 21.5, -14], members: [6, 6] }],
      player: { position: [0.25, 21.5, -12.5], bearing: 0 },
      attemptPolicy: persistent,
    },
  ],
  starts: [
    notSiteDefault(
      fixture({
        id: site,
        site,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          // One cable joins the box to the siren, the other runs home from the box.
          { id: 'siren_cable', item: 'power_cable', destination: { kind: 'hand', role: 'dominant' } },
          { id: 'home_cable', item: 'power_cable', destination: { kind: 'hand', role: 'off' } },
          { id: 'remote', item: 'remote_control', destination: { kind: 'pocket', parent: 'jeans', pocket: 0 } },
        ],
      }),
    ),
  ],
};
