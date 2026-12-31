import { Character } from '@skelly/engine/internal/core/character.ts';
import { practiseClimb } from '@skelly/engine/internal/core/climbPractice.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const registry = baseRegistry();
const tuning = registry.player.get('player')!.ledge;
const BLOCK_METRES = 0.5;
const HIGH = tuning.practice.highRiseMetres + 0.2;
const LOW = (tuning.effort.freeRise + tuning.practice.highRiseMetres) / 2;

const rested = { calories: 100, hydration: 100, fatigue: 50 };
const sleptOff = (character: Character, fatigue: number) =>
  character.convertSleepingRecovery(rested, { ...rested, fatigue: rested.fatigue - fatigue });

const climber = (character = new Character(registry), content = registry) => {
  const gained = () => [character.skills.athletics!, character.practice.athletics!];
  /** Climbs to a landing `metres` along the level, and says whether it taught. */
  const climb = (metres: number, riseMetres = HIGH, paid = 1): boolean => {
    const before = gained();
    practiseClimb({ registry: content, tuning, blockSize: BLOCK_METRES }, character, {
      paid,
      riseMetres,
      landing: [metres / BLOCK_METRES, 4, 0],
    });
    return gained().join() !== before.join();
  };
  return { character, climb };
};

describe('practice from climbing', () => {
  it('neither claims a place nor restarts the sleep count for an activity that awards nothing', () => {
    const content = baseRegistry();
    content.skills.get('athletics')!.training!.activities!.climb!.practice = 0;
    const { character, climb } = climber(new Character(content), content);
    expect(climb(0)).toBe(true);
    sleptOff(character, tuning.practice.sleepFatigue / 2);
    const elsewhere = 2 * tuning.practice.spacingMetres;
    expect(climb(elsewhere, LOW)).toBe(false);
    sleptOff(character, tuning.practice.sleepFatigue / 2);
    expect(climb(0)).toBe(true);
    expect(climb(elsewhere)).toBe(true);
  });

  it('teaches a place once, and another only once it is far enough from every one before', () => {
    const { climb } = climber();
    const { spacingMetres } = tuning.practice;
    expect(climb(spacingMetres - 0.5)).toBe(true);
    // Across a multiple of the spacing, and still near.
    expect(climb(spacingMetres + 0.5)).toBe(false);
    expect(climb(2 * spacingMetres)).toBe(true);
  });

  it('keeps places through a save until enough sleep, counted across its segments', () => {
    const { character, climb } = climber();
    climb(0);
    sleptOff(character, tuning.practice.sleepFatigue / 2);
    const loaded = climber(Character.restoreState(registry, structuredClone(character.snapshotState())));
    expect(loaded.climb(0)).toBe(false);
    sleptOff(loaded.character, tuning.practice.sleepFatigue / 2);
    expect(loaded.climb(0)).toBe(true);
  });

  it('remembers no more places than content allows, and teaches nothing further until sleep', () => {
    const { character, climb } = climber();
    const { places, spacingMetres } = tuning.practice;
    for (let place = 0; place < places; place++) {
      climb(place * spacingMetres);
    }
    expect(climb(places * spacingMetres)).toBe(false);
    const saved = structuredClone(character.snapshotState());
    saved.climbed.places.push([0, 0]);
    expect(() => Character.restoreState(registry, saved)).toThrow('climbed places');
  });

  it('stops the lower climbs teaching at their tier, without using a place up', () => {
    const { character, climb } = climber();
    const tier = registry.skills.get('athletics')!.training!.activities!.climb!.tier!;
    character.initializeProgression({ athletics: tier }, []);
    expect(climb(0, LOW)).toBe(false);
    expect(climb(0, HIGH)).toBe(true);
  });
});
