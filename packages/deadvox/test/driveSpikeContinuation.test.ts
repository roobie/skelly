import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import {
  DRIVES,
  type Drive,
  type DriveName,
  driveFrom,
  driveOn,
  firstDifference,
} from './driveSpikeContinuationSupport.ts';

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

const MODELS = ['raycast', 'arcade'] as const;

describe('a drive saved part way and restored into a fresh world', () => {
  for (const model of MODELS) {
    for (const name of Object.keys(DRIVES) as DriveName[]) {
      it(`goes on bit for bit under the ${model} model, saved during ${name}`, () => {
        const drive: Drive = DRIVES[name];
        const { saved, trace } = driveOn(drive, model);

        expect(firstDifference(trace, driveFrom(drive, model, saved))).toBeUndefined();
      });
    }
  }
});
