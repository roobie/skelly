import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import body from '../../../mods/skelly.body/body.json' with { type: 'json' };
import power from '../../../mods/skelly.electric-power/electric-power-items.json' with { type: 'json' };
import switching from '../../../mods/skelly.electric-power/remote-switching.content.ts';
import enemies from '../skelly.deadvox.actors/enemies.json' with { type: 'json' };

const site = 'siren_look';
const lootContext = { usage: ['Residential'], tier: 'Tier1' };
const shambler = enemies.actors.find(({ id }) => id === 'shambler')!;

const powerCable = power.items.find(({ id }) => id === 'power_cable')!;
const remote = switching.items.find(({ id }) => id === 'remote_control')!;
const playerBody = body.body.find(({ id }) => id === 'player')!;
// Each cable only just reaches what the check walks, so the long one tightens on the way home and pulls out a step
// past the breaker; the remote reaches from home to the switch box.
const cable = (id: string, name: string, lengthMetres: number) => ({
  ...powerCable,
  id,
  name,
  cable: { ...powerCable.cable!, lengthMetres },
});
const linkCable = cable('siren_look_link_cable', 'Short power cable', 3);
const homeCable = cable('siren_look_home_cable', 'Long power cable', 14);
const homeRemote = {
  ...remote,
  id: 'siren_look_remote',
  name: 'Home remote',
  remote: { ...remote.remote!, rangeMetres: 16 },
};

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
  // A jump's grunt is a noise everyone hears, which would show the group noticing the player it otherwise ignores.
  body: [{ ...playerBody, sounds: { ...playerBody.sounds, strain: 'breath_exhale' } }],
  items: [linkCable, homeCable, homeRemote],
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
      // The box stands on the player's side of the siren, and is loose like any box a player builds.
      layers: [
        ['=', '='],
        ['S', 'X'],
        ['S', '.'],
        ['S', '.'],
      ],
    },
    {
      // The breaker is loose, so its carried end can be looked at; the ground past it is open.
      id: 'siren_look_home',
      size: [6, 3, 2],
      lootContext,
      palette: {
        '=': 'concrete',
        '.': 'air',
        B: { furniture: 'main_breaker' },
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
          { id: 'siren_cable', item: linkCable.id, destination: { kind: 'hand', role: 'dominant' } },
          { id: 'home_cable', item: homeCable.id, destination: { kind: 'hand', role: 'off' } },
          { id: 'remote', item: homeRemote.id, destination: { kind: 'pocket', parent: 'jeans', pocket: 0 } },
        ],
      }),
    ),
  ],
};
