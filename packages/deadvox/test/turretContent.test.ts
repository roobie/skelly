import { raycast } from '@skelly/engine/internal/core/raycast.ts';
import { FurnitureSchema } from '@skelly/engine/internal/core/schema/furniture.ts';
import { BlockEntities, type Vec3 } from '@skelly/engine/world';
import { safeParse } from 'valibot';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { TURRET, turretDevice, turretLook, turretPiece, turretSound, turretSpec, withTurret } from './turretFixture.ts';

const MUTE = 'fixture_mute_beam';
const SPACED = 'fixture_spaced_beam';
const LOSES_SHOTS = 'every shot must play and make noise';
const sounds = [
  turretSound,
  { ...turretSound, id: MUTE, noise: { ...turretSound.noise, enabled: false } },
  { ...turretSound, id: SPACED, minIntervalSimSeconds: 0.05 },
];

const spec = (change: object) => turretPiece({ turret: { ...turretSpec, ...change } });
const beam = (change: object) => spec({ beam: { ...turretSpec.beam, ...change } });
const OWN_VIEW = 'the piece blocks its own view from there';

/** Pieces that name something wrong elsewhere, so only the assembled content can refuse them. */
const unfit = [
  { title: 'no power', piece: turretPiece({ power: undefined }), refusal: 'a turret draws on a consumer' },
  {
    title: 'a source for a device',
    piece: turretPiece({ power: { device: 'fuel_generator', fuelLitres: 0, enabled: false } }),
    refusal: 'a turret draws on a consumer',
  },
  {
    title: 'no look for its head',
    piece: turretPiece({ power: { device: TURRET, fuelLitres: 0, enabled: true } }),
    refusal: 'a turret needs a turret look for its head',
  },
  { title: 'an unknown damage kind', piece: beam({ kind: 'no_kind' }), refusal: 'no damage kind "no_kind"' },
  { title: 'an unknown sound', piece: beam({ sound: 'no_sound' }), refusal: 'no sound event "no_sound"' },
  {
    title: 'an unknown lock sound',
    piece: spec({ lockSound: 'no_lock_sound' }),
    refusal: 'no sound event "no_lock_sound"',
  },
  { title: 'a beam no actor can hear', piece: beam({ sound: MUTE }), refusal: LOSES_SHOTS },
  { title: 'a beam that cannot sound twice at once', piece: beam({ sound: SPACED }), refusal: LOSES_SHOTS },
  {
    title: 'a head outside the piece',
    piece: spec({ pivot: [0.5, 4, 0.5] }),
    refusal: 'must stay within the furniture size',
  },
  { title: 'a head inside its own post', piece: spec({ pivot: [0.5, 1.5, 0.5] }), refusal: OWN_VIEW },
  {
    title: 'a head inside a whole-box piece',
    piece: turretPiece({ shape: undefined, solidFill: undefined }),
    refusal: OWN_VIEW,
  },
];

describe('turret content', () => {
  // One build holds every case, since each build validates the whole base content.
  const furniture = [turretPiece(), ...unfit.map(({ piece }, at) => ({ ...piece, id: `${TURRET}_${at}` }))];
  const { issues } = buildFixtureRegistry([
    ...baseContentSources(),
    { source: 'turret-fixture', data: { sounds, powerDevices: [turretDevice], furniture } },
  ]);
  const refusals = (at: number) =>
    issues.filter(({ path }) => path.startsWith(`furniture[${at}].`)).map(({ message }) => message);

  it('admits a turret whose head stands clear of its own blocks', () => {
    expect(safeParse(FurnitureSchema, turretPiece()).success).toBe(true);
    expect(refusals(0)).toEqual([]);
    // The build above drops a source with a refusal, so the registry the other turret cases use is built of its own.
    expect(withTurret(baseRegistry()).furniture.get(TURRET)?.turret).toBeDefined();
  });

  it.each(unfit.map(({ title, refusal }, at) => [title, refusal, at + 1] as const))('refuses %s', (_, refusal, at) => {
    expect(refusals(at)).toContain(refusal);
  });

  it.each([
    ['no range', spec({ rangeMetres: 0 })],
    ['a wedge past a circle', spec({ wedge: { ...turretSpec.wedge, widthDegrees: 400 } })],
    ['a head that cannot turn', spec({ turnDegreesPerSimSecond: 0 })],
    ['no interval between shots', spec({ intervalSimSeconds: 0 })],
    ['a beam that does no damage', beam({ damage: 0 })],
  ])('refuses %s', (_, piece) => {
    expect(safeParse(FurnitureSchema, piece).success).toBe(false);
  });

  it('lets no shipped turret hide any of its own wedge from itself', () => {
    const registry = baseRegistry();
    const turrets = [...registry.furniture.values()].filter(({ turret }) => turret);
    expect(turrets).not.toEqual([]);
    for (const { id, size, turret } of turrets) {
      const pieces = new BlockEntities(registry);
      pieces.add({ type: id, pos: [0, 0, 0], size, facing: 'n' });
      const { pivot, wedge } = turret!;
      const hidden: { yaw: number; pitch: number }[] = [];
      // Its own blocks are below or above the head, so they hide the edges of the wedge before anything within it.
      for (const pitch of [-wedge.downDegrees, wedge.upDegrees]) {
        for (let step = -12; step <= 12; step++) {
          const yaw = (step / 24) * wedge.widthDegrees;
          const [turn, tilt] = [(yaw * Math.PI) / 180, (pitch * Math.PI) / 180];
          const direction: Vec3 = [Math.sin(turn) * Math.cos(tilt), Math.sin(tilt), -Math.cos(turn) * Math.cos(tilt)];
          if (raycast(pivot, direction, Math.hypot(...size), (x, y, z) => pieces.obstructs(x, y, z, 'sight'))) {
            hidden.push({ yaw, pitch });
          }
        }
      }
      expect(hidden, id).toEqual([]);
    }
  });

  it('refuses a round part whose outline runs backwards, which would be drawn inside out', () => {
    const outline = [
      { at: 0, radius: 0.1 },
      { at: 0.2, radius: 0.1 },
    ];
    const admits = (points: typeof outline) => {
      const barrel = { position: [0, 0, 0], axis: 'z', outline: points, sides: 8, color: '#777777' };
      const instruments = { ...turretLook, head: [barrel] };
      return safeParse(
        FurnitureSchema,
        turretPiece({ power: { device: TURRET, fuelLitres: 0, enabled: true, instruments } }),
      ).success;
    };
    expect(admits(outline)).toBe(true);
    expect(admits([...outline].reverse())).toBe(false);
  });
});
