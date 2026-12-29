// What a completed climb teaches: each place once until the survivor has slept, so one box cannot be climbed for
// experience (`packages/deadvox/DESIGN.md`, "Climbing").

import { claimed } from './capabilities.ts';
import type { Character } from './character.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { LedgeDef } from './schema/ledge.ts';
import { SKILL_LEVEL_MAX } from './skillLevels.ts';
import { skillActivityPractice } from './skillTraining.ts';

export interface ClimbedPlacesState {
  /** Level positions that have taught since the last sleep, in metres. */
  places: [number, number][];
  /** Fatigue slept off since the last of them. */
  slept: number;
}

const practiceTuning = (registry: Registry) => claimed(registry.player, 'player')?.ledge.practice;

export class ClimbedPlaces {
  private places: [number, number][] = [];
  private slept = 0;

  /** Keeps a place and says so, unless one nearer than `spacingMetres` is kept or `capacity` of them are. */
  credit([x, z]: readonly [number, number], { spacingMetres, places: capacity }: LedgeDef['practice']): boolean {
    const near = this.places.some(([px, pz]) => Math.hypot(x - px, z - pz) < spacingMetres);
    if (near || this.places.length >= capacity) {
      return false;
    }
    this.places.push([x, z]);
    this.slept = 0;
    return true;
  }

  /** Sleep counts across its segments; enough of it makes every place fresh again. */
  sleep(registry: Registry, fatigueCleared: number): void {
    const needed = practiceTuning(registry)?.sleepFatigue;
    if (needed === undefined || this.places.length === 0) {
      return;
    }
    this.slept += fatigueCleared;
    if (this.slept >= needed) {
      this.places = [];
      this.slept = 0;
    }
  }

  snapshot(): ClimbedPlacesState {
    return { places: this.places.map(([x, z]) => [x, z]), slept: this.slept };
  }

  restore(registry: Registry, { places, slept }: ClimbedPlacesState): void {
    // Without player tuning nothing can be climbed, so nothing may have been saved.
    if (places.length > (practiceTuning(registry)?.places ?? 0)) {
      throw new Error('Too many saved climbed places');
    }
    this.places = places.map(([x, z]) => [x, z]);
    this.slept = slept;
  }
}

/** A climb that has arrived, as far as practice reads it. */
export interface CompletedClimb {
  /** The stamina it took when it started. */
  readonly paid: number;
  readonly riseMetres: number;
  readonly landing: Vec3;
}

/**
 * Practice for a climb that was paid for, in whichever skill content gives the athletics role.
 */
export const practiseClimb = (
  { registry, tuning, blockSize }: { registry: Registry; tuning: LedgeDef; blockSize: number },
  character: Character,
  { paid, riseMetres, landing }: CompletedClimb,
): void => {
  const skill = character.skillForCapability('athletics');
  if (!skill || paid <= 0) {
    return;
  }
  const activity = riseMetres > tuning.practice.highRiseMetres ? 'high_climb' : 'climb';
  const { practice, tier = SKILL_LEVEL_MAX } = skillActivityPractice(registry, skill, activity);
  // A climb that can teach nothing more does not use its place up.
  if (
    practice > 0 &&
    character.skills[skill]! < tier &&
    character.climbed.credit([landing[0] * blockSize, landing[2] * blockSize], tuning.practice)
  ) {
    character.awardPractice(skill, practice, tier);
  }
};
