import type { ActorDef } from '@skelly/engine/content';
import { simRate } from '@skelly/engine/internal/core/time.ts';
import { createSession, IDLE } from '@skelly/engine/session';
import { makeScale, type SolidAt, World } from '@skelly/engine/world';
import { describe, expect, it, vi } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry, startupContent } from './baseRegistry.ts';
import { bodyStrikeClass, withMeleeClasses } from './fixtures/bodyStrike.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import { withoutCombatSkills } from './fixtures/withoutCombatSkills.ts';

const registry = baseRegistry();
const FLAT: SolidAt = (_x, y) => y === 0;
const SCALE = makeScale(0.5);
const shambler = registry.actors.get('shambler')!;
const STRIKE = bodyStrikeClass('fixture_hit', { damage: 12 });
const STRIKE_DAMAGE = STRIKE.body!.damage;
const move: NonNullable<ActorDef['attack']>['moves'][number] = {
  id: 'fixture-hit',
  motion: 'swing',
  weight: 1,
  strike: STRIKE.id,
  hitRegions: [{ region: 'leftArm', weight: 1 }],
};
const attacker: ActorDef = { ...shambler, attack: { ...shambler.attack!, moves: [move] } };
const leaperContent = startupContent().registry;
const leaper = leaperContent.actors.get('leaper')!;
const POUNCE_STRIKE = bodyStrikeClass('fixture_pounce', { damage: 17 });
const pounceMove: NonNullable<ActorDef['pounce']>['moves'][number] = {
  id: 'fixture-pounce',
  weight: 1,
  strike: POUNCE_STRIKE.id,
  hitRegions: [{ region: 'leftArm', weight: 1 }],
};
const pouncer: ActorDef = { ...leaper, pounce: { ...leaper.pounce!, moves: [pounceMove] } };
/** Mid-band, in blocks, so the leaper pounces on first sight. */
const pounceStart = (leaper.pounce!.rangeBand.nearMetres + leaper.pounce!.rangeBand.farMetres) / 2 / SCALE.blockSize;
const playerBody = registry.body.get('player')!;

/** Pins the full-block roll's outcome by making the full-block chance 0 or 1 at every skill level. */
const withFullBlockChance = (chance: number, content = registry) => ({
  ...content,
  combatPolicy: new Map(
    [...content.combatPolicy].map(([id, policy]) => [
      id,
      {
        ...policy,
        melee: {
          ...policy.melee!,
          blockChanceMinimum: chance,
          mitigationMinimum: 0.5,
          // Only the stamina cost still answers to skill, so neither block share moves with level.
          skills: { staminaPerAbsorbedPoint: policy.melee!.skills?.staminaPerAbsorbedPoint },
        },
      },
    ]),
  ),
});

/** A player who starts winded and stays so for the whole fixture, as after a long sprint. */
const winded = {
  ...registry,
  pools: new Map(
    [...registry.pools].map(([id, pool]) => [
      id,
      id === playerBody.resources.exertion
        ? { ...pool, recovery: { clock: 'sim' as const, perSimSecond: simRate(0.001) } }
        : pool,
    ]),
  ),
};

const strike = ({
  content = registry,
  blocking = true,
  seed = 73,
  actor = attacker,
  at = 1.2,
  simSeconds = attacker.attack!.windupSimSeconds + 2,
} = {}) => {
  const sounds: string[] = [];
  const blocks: { jolt: number; full: boolean }[] = [];
  const session = createSession({
    registry: withMeleeClasses(content, STRIKE, POUNCE_STRIKE),
    actorFigureFiles: stackActorFigureFiles(content),
    world: new World(),
    isSolid: FLAT,
    isOpaque: FLAT,
    scale: SCALE,
    seed,
    start: 43_200,
    spawn: [0, 1, 0],
    ready: () => true,
    controls: {
      active: () => true,
      blocking: () => blocking,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: {
      play: ({ event }) => {
        sounds.push(event);
      },
    },
    notice: () => undefined,
    refusal: () => undefined,
    onRead: () => undefined,
    onBlock: (jolt, full) => {
      blocks.push({ jolt: jolt.strength, full });
    },
  });
  if (content.pools === winded.pools) {
    session.sim.body.spendExertion(session.sim.needs, session.sim.body.exertion.amount);
  }
  session.sim.paused = false;
  session.actors.add(actor, [at, 1, 0], [-1, 0, 0]);
  const hit = vi.spyOn(session.sim, 'hit');
  const maxFrames = Math.ceil(simSeconds * 60);
  for (let frame = 0; frame < maxFrames && hit.mock.calls.length === 0 && blocks.length === 0; frame++) {
    session.frame(1 / 60);
  }
  return {
    hits: hit.mock.calls.map(([damage, , region, effects]) => ({ damage, region, effects })),
    causes: hit.mock.calls.map(([, cause]) => cause),
    blockSounds: sounds.filter((event) => event.startsWith('player_block_')),
    blocks,
    stamina: session.sim.body.exertion.amount,
    practice: session.character.practice[fixtureIds.meleeCombat] ?? 0,
  };
};

describe('melee blocking in a session', () => {
  it('blocks at the policy baseline without a melee skill or progression', () => {
    const { registry: content, issues } = withoutCombatSkills();
    expect(issues).toEqual([]);
    const guarded = strike({ content: withFullBlockChance(0, content) });
    expect(guarded.hits).toHaveLength(1);
    expect(guarded.hits[0]!.damage).toBeLessThan(STRIKE_DAMAGE);
    expect(guarded.blocks).toHaveLength(1);
    expect(guarded.practice).toBe(0);
  });
  it('passes a partial block’s leftover to the same region and kind, paid for in stamina', () => {
    const open = strike({ content: withFullBlockChance(0), blocking: false });
    const guarded = strike({ content: withFullBlockChance(0) });
    expect(open.hits).toEqual([{ damage: STRIKE_DAMAGE, region: 'leftArm', effects: { kind: 'blunt' } }]);
    expect(open.causes).toEqual([attacker.cause]);
    expect(guarded.hits).toHaveLength(1);
    expect(guarded.hits[0]!.damage).toBeGreaterThan(0);
    expect(guarded.hits[0]!.damage).toBeLessThan(STRIKE_DAMAGE);
    expect(guarded.hits[0]).toMatchObject({ region: 'leftArm', effects: { kind: 'blunt' } });
    expect(guarded.stamina).toBeLessThan(open.stamina);
    expect(guarded.practice).toBeGreaterThan(open.practice);
    expect(guarded.blockSounds).toEqual(['player_block_partial']);
    expect(guarded.blocks).toHaveLength(1);
    expect(guarded.blocks[0]!.full).toBe(false);
    expect(guarded.blocks[0]!.jolt).toBeGreaterThan(0);
  });

  it('stops the whole blow on a full block, with its own sound', () => {
    const guarded = strike({ content: withFullBlockChance(1) });
    expect(guarded.hits).toEqual([]);
    expect(guarded.blockSounds).toEqual(['player_block_full']);
    expect(guarded.blocks.map(({ full }) => full)).toEqual([true]);
  });

  it('absorbs nothing while winded, even when the roll would be a full block', () => {
    const guarded = strike({ content: withFullBlockChance(1, winded) });
    expect(guarded.hits).toEqual([{ damage: STRIKE_DAMAGE, region: 'leftArm', effects: { kind: 'blunt' } }]);
    expect(guarded.blockSounds).toEqual([]);
    expect(guarded.blocks).toEqual([]);
  });

  it('lets a pounce through a raised guard whole, whatever the block roll', () => {
    for (const chance of [0, 1]) {
      const pounced = strike({
        content: withFullBlockChance(chance, leaperContent),
        actor: pouncer,
        at: pounceStart,
        simSeconds: 10,
      });
      expect(pounced.hits, `full-block chance ${chance}`).toEqual([
        { damage: POUNCE_STRIKE.body!.damage, region: 'leftArm', effects: { kind: 'blunt' } },
      ]);
      expect(pounced.blocks, `full-block chance ${chance}`).toEqual([]);
    }
  });

  it('repeats the same block outcome for the same seed', () => {
    const first = strike({ seed: 91 });
    expect(first.blocks).toHaveLength(1);
    expect(strike({ seed: 91 })).toEqual(first);
  });
});
