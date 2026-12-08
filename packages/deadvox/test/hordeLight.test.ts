import { buildRegistry, requireDayCycle } from '@skelly/engine/content';
import { dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { makeScale, type Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

const { registry } = buildRegistry(baseContentSources());
const base = registry.actors.get('shambler')!;
const type = { ...base, agent: { ...base.agent!, sightCone: 180, hearing: 0, lightSightScale: 1 } };
const scale = makeScale(0.5);

const fixture = ({ blocked = false, sunlit = false, carried = false, near = false } = {}) => {
  const player: PlayerSense = {
    pos: [1000, 1, 1000],
    facing: [0, 0, 1],
    movement: 'still',
    lit: false,
    lightSeenFrom: 0,
    eyeHeightMetres: 1.3,
  };
  const options = {
    player: () => player,
    isSolid: (_x: number, y: number) => y === 0,
    isOpaque: () => blocked,
    dayPhase: () => dayPhaseAt(requireDayCycle(registry), 0),
    blockSize: scale.blockSize,
    physics: physicsFor(scale),
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: stackActorFigureFiles(registry),
    activeActorRadiusMetres: 10_000,
    hurtPlayer: () => undefined,
  };
  const system = new ActorSystem(options);
  system.addHorde('light-group', type, [0, 1, 0], 1);
  const [, member] = [...system.store.entries()][0]!;
  const pos: Vec3 = [member.body.pos[0] + (near ? 1 : 40), member.body.pos[1], member.body.pos[2]];
  const light = { pos, seenFrom: 200, heightMetres: 1, carried, sunlit };
  player.lightSources = [light];
  return { system, options, player, light, horde: () => system.snapshotState().hordes[0]! };
};

it('gives the group a visible non-carried light target without relying on member perception updates', () => {
  const f = fixture();
  f.system.tickBackground(0.1, 0.1);
  expect(f.horde().target).toEqual(f.light.pos);
  expect(f.horde()).toMatchObject({ mode: 'light', heard: { tier: 'near' } });
});

it.each([{ blocked: true }, { sunlit: true }, { carried: true }])(
  'does not give a group a light target when %j',
  (condition) => {
    const f = fixture(condition);
    f.system.tickBackground(0.1, 0.1);
    expect(f.horde().target).not.toEqual(f.light.pos);
    expect(f.horde().heard).toBeUndefined();
  },
);

it('retains light habituation through save and renews attraction only after the source goes away', () => {
  const f = fixture({ near: true });
  f.system.tickBackground(0.1, 0.1);
  expect(f.horde().habituated).toHaveLength(1);
  const { source } = f.horde().habituated[0]!;
  const saved = JSON.parse(JSON.stringify(f.system.snapshotState()));
  const restored = new ActorSystem(f.options);
  restored.restoreState(saved, (id) => (id === type.id ? type : registry.actors.get(id)));
  const horde = () => restored.snapshotState().hordes[0]!;
  const coolOff = type.agent.hordeHabituationCoolOffSimSeconds;
  restored.tickBackground(0.1, coolOff * 2);
  expect(horde().habituated.map((entry) => entry.source)).toEqual([source]);
  expect(horde().target).toEqual(saved.hordes[0].target);
  expect(horde().heard).toBeUndefined();
  f.player.lightSources = [];
  restored.tickBackground(0.1, coolOff * 4);
  expect(horde().habituated).toEqual([]);
  f.player.lightSources = [f.light];
  restored.tickBackground(0.1, coolOff * 4 + 0.1);
  expect(horde().habituated.map((entry) => entry.source)).toEqual([source]);
});
