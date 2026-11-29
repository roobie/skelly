import { buildRegistry, requireDayCycle } from '@skelly/engine/content';
import { dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { makeScale, type SolidAt } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

const { registry } = buildRegistry(baseContentSources());
const type = registry.actors.get('shambler')!;
const scale = makeScale(0.5);
const sense = (): PlayerSense => ({
  pos: [1000, 1, 1000],
  facing: [0, 0, 1],
  movement: 'still',
  lit: false,
  lightSeenFrom: 40,
  eyeHeightMetres: 1.3,
  stance: 'standing',
});

for (const tier of ['active', 'background'] as const) {
  it(`lets calm ${tier} horde members stroll and pause independently${tier === 'active' ? ' without bashing a wall' : ''}`, () => {
    const solid: SolidAt = (x, y, z) => y === 0 || (y >= 1 && y <= 6 && (x <= -3 || x >= 3 || z <= -3 || z >= 3));
    let blows = 0;
    const system = new ActorSystem({
      player: sense,
      isSolid: solid,
      isOpaque: solid,
      dayPhase: () => dayPhaseAt(requireDayCycle(registry), 12 * 3600),
      blockSize: scale.blockSize,
      physics: physicsFor(scale),
      tuning: TEST_SENSE_TUNING,
      actorFigureFiles: stackActorFigureFiles(registry),
      activeActorRadiusMetres: tier === 'active' ? 10_000 : 1,
      hurtPlayer: () => undefined,
      bashableAhead: () => true,
      bashObstacle: () => {
        blows += 1;
        return 'resisted';
      },
    });
    system.addHorde('calm-fixture', type, [0, 1, 0], 6);
    let touchedWall = false;
    let independentHeadings = false;
    let differentPhases = false;
    const duration = 4 * (type.agent!.wander.idleSimSeconds.max + type.agent!.wander.strollSimSeconds.max);
    const dt = tier === 'active' ? 1 / 60 : 0.5;
    for (let step = 0; step < duration / dt; step++) {
      if (tier === 'active') {
        system.tick(dt);
      }
      if (tier === 'background' || step % 30 === 0) {
        system.tickBackground(0.5, step * dt);
      }
      const members = [...system.store.entries()].map(([, member]) => member);
      touchedWall ||= members.some((member) => member.obstacleContact);
      const strolling = members.filter((member) => member.agent!.mode === 'stroll');
      independentHeadings ||= strolling.some((a) =>
        strolling.some(
          (b) =>
            a.agent!.strollHeading[0] * b.agent!.strollHeading[0] +
              a.agent!.strollHeading[2] * b.agent!.strollHeading[2] <
            0.5,
        ),
      );
      differentPhases ||= members.some((member) => member.agent!.mode === 'idle') && strolling.length > 0;
    }
    if (tier === 'active') {
      expect(touchedWall).toBe(true);
      expect(blows).toBe(0);
    }
    expect(independentHeadings).toBe(true);
    expect(differentPhases).toBe(true);
  });
}
