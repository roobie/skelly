import { restingGunhouse } from '@skelly/engine/internal/core/blockEntities.ts';
import { FurnitureSchema } from '@skelly/engine/internal/core/schema/furniture.ts';
import { BlockEntities, type Vec3 } from '@skelly/engine/world';
import { safeParse } from 'valibot';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { baseRegistry, overlayContent } from './baseRegistry.ts';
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
  {
    // It is cover as the head rests, and nothing finds a piece in a cell that is not its own.
    title: 'armour beside the piece',
    piece: turretPiece({
      power: {
        device: TURRET,
        fuelLitres: 0,
        enabled: true,
        instruments: { ...turretLook, yoke: [{ position: [1, -0.3, 0], size: [0.4, 0.1, 0.2], color: '#555555' }] },
      },
    }),
    refusal: 'must stay within the furniture size as the head rests',
  },
];

/** Armour flush with the piece's left face, which rounding puts a sliver outside it; any sliver counts as filled. */
const flush = turretPiece({
  id: `${TURRET}_flush`,
  solidFill: 0,
  power: {
    device: TURRET,
    fuelLitres: 0,
    enabled: true,
    instruments: { ...turretLook, yoke: [{ position: [-0.4, -0.3, 0], size: [0.2, 0.1, 0.2], color: '#555555' }] },
  },
});

describe('turret content', () => {
  // One build holds every case, since each build validates the whole base content.
  const furniture = [turretPiece(), ...unfit.map(({ piece }, at) => ({ ...piece, id: `${TURRET}_${at}` })), flush];
  const { issues } = buildFixtureRegistry([
    ...baseContentSources(),
    { source: 'turret-fixture', data: { sounds, powerDevices: [turretDevice], furniture } },
  ]);
  const refusals = (at: number) =>
    issues.filter(({ path }) => path.startsWith(`furniture[${at}].`)).map(({ message }) => message);

  it('admits a turret that names nothing wrong', () => {
    expect(safeParse(FurnitureSchema, turretPiece()).success).toBe(true);
    expect(refusals(0)).toEqual([]);
    // The build above drops a source with a refusal, so the registry the other turret cases use is built of its own.
    expect(withTurret(baseRegistry()).furniture.get(TURRET)?.turret).toBeDefined();
  });

  it.each(unfit.map(({ title, refusal }, at) => [title, refusal, at + 1] as const))('refuses %s', (_, refusal, at) => {
    expect(refusals(at)).toContain(refusal);
  });

  it('admits armour flush with a face, and blocks no cell beside the piece for its rounding', () => {
    expect(refusals(furniture.indexOf(flush))).toEqual([]);
    const registry = overlayContent(withTurret(baseRegistry()), [
      { source: 'flush-turret', data: { furniture: [flush] } },
    ]);
    expect(restingGunhouse(registry.furniture.get(flush.id)!)[0]!.position[0]).toBeLessThan(0);
    const entities = new BlockEntities(registry);
    const pos: Vec3 = [4, 1, 4];
    const piece = entities.add({ type: flush.id, pos, size: [1, 3, 1], facing: 'n' })!;
    const blocked = entities.blockingBoxes(piece).map((box) => box.pos);
    expect(blocked).toContainEqual([4, 2, 4]);
    expect(blocked.filter(([x, , z]) => x !== pos[0] || z !== pos[2])).toEqual([]);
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

  it('refuses a round part whose outline runs backwards or has no width, which would be drawn inside out or not at all', () => {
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
    expect(admits([{ at: 0.1, radius: 0 }, ...outline.slice(1)])).toBe(true);
    expect(admits(outline.map(({ at }) => ({ at, radius: 0 })))).toBe(false);
  });
});
