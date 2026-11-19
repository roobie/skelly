import process from 'node:process';
import { buildRegistry } from '@skelly/engine/content';
import { figureBodyFrame } from '@skelly/engine/internal/core/playerLookPose.ts';
import {
  DollRigSchema,
  WieldClipSchema,
  WieldMotionsSchema,
} from '@skelly/engine/internal/core/schema/wieldMotions.ts';
import { add, type Quaternion, rotateVector, sub } from '@skelly/engine/math';
import { admitPacks } from '@skelly/engine/packs';
import {
  applyPoint,
  boneTransforms,
  decodeFrame,
  meleeGripClass,
  mulMV,
  placeWieldHold,
  playerLookPose,
  retargetWieldPose,
  wieldClipPosesArm,
  wieldGuardClip,
} from '@skelly/engine/pose';
import type { Vec3 } from '@skelly/engine/world';
import { parse } from 'valibot';
import { describe, expect, it } from 'vitest';
import { declaredFileReader, readBundledPacks } from '../tools/readBundledPacks.ts';

/** The doll's wrist sits 2 mm from the arm model's, so the retargeted hand may land that far off and a little more. */
const HAND_TOLERANCE_METRES = 0.005;
const EXACT = 1e-9;

const packs = readBundledPacks(process.cwd(), 'skelly.deadvox');
const admitted = admitPacks(packs);
const { registry } = buildRegistry(admitted.sources);
const { models } = registry;
const read = declaredFileReader(process.cwd(), admitted.packs, packs);
const [row] = registry.wieldMotions.values();
const { source } = registry.contentOrigins.get(`wieldMotions:${row!.id}`)!;
const parsed = (file: string): unknown => JSON.parse(read(source, file).toString('utf8'));
const rig = parse(DollRigSchema, parsed(row!.rig));
const motions = parse(WieldMotionsSchema, parsed(row!.clips));
const figure = registry.figures.get('player')!;
const { place } = figureBodyFrame(figure, models);

const distance = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** The doll's model frame faces +z; the figure's pose frame is it turned half round. */
const halfTurned = ([x, y, z]: Readonly<Vec3>): Vec3 => [-x, y, -z];

/** The guard on the doll, its pelvis left where the hips are, and the same guard retargeted onto the standing figure. */
const posedGuard = (grip: 'onehand' | 'twohand') => {
  const clip = wieldGuardClip(motions, grip)!;
  const [frame] = clip.frames;
  const doll = boneTransforms(rig.bones, decodeFrame({ ...frame!, root: [0, 0, 0] }));
  const dollPoint = (bone: string, at?: Vec3): Vec3 => {
    const head = at ?? rig.bones.find(({ id }) => id === bone)!.head;
    return place(applyPoint(doll.get(bone)!, head));
  };
  const stance = retargetWieldPose({ rig, frame: frame!, held: clip.held, figure, models });
  const look = playerLookPose({ figure, models, pitch: 0, stance: 'standing', upperBody: stance.upperBody });
  return { clip, doll, dollPoint, stance, look, placed: placeWieldHold(stance, look) };
};

describe('wield stance', () => {
  it('names the grip class by the hands a melee weapon takes, and no class for anything else', () => {
    expect(meleeGripClass(registry.items.get('crowbar')!)).toBe('onehand');
    expect(meleeGripClass(registry.items.get('sledgehammer')!)).toBe('twohand');
    expect(meleeGripClass(registry.items.get('hiking_backpack')!)).toBeUndefined();
  });

  it('finds each class guard, and tells an arm the clip poses from one it leaves alone', () => {
    const guard = wieldGuardClip(motions, 'onehand')!;
    expect(guard).toBe(motions.clips.onehand_stance_guard);
    expect(wieldGuardClip(motions, 'twohand')).toBe(motions.clips.twohand_stance_guard);
    // The onehand guard leaves the left hand at rest but closes the free arm by the chest.
    expect(guard.frames[0]!.rotations['hand.L']).toEqual([0, 0, 0, 1]);
    expect(wieldClipPosesArm(guard, 'left')).toBe(true);
    const still = { ...guard, frames: [{ root: guard.frames[0]!.root, rotations: { 'hand.L': [0, 0, 0, 1] } }] };
    expect(wieldClipPosesArm(parse(WieldClipSchema, still), 'left')).toBe(false);
  });

  it('leaves the pelvis only a turn about the spine pivot, so folding it into the chest moves no joint', () => {
    for (const grip of ['onehand', 'twohand'] as const) {
      const { doll } = posedGuard(grip);
      const spine = rig.bones.find(({ id }) => id === 'spine')!.head;
      expect(distance(applyPoint(doll.get('pelvis')!, spine), spine)).toBeLessThan(EXACT);
    }
  });

  it.each(['onehand', 'twohand'] as const)('lands the %s guard hand and seat on the doll', (grip) => {
    const { clip, doll, dollPoint, look, placed } = posedGuard(grip);
    const dollWrists = { right: dollPoint('hand.R'), left: dollPoint('hand.L') };
    for (const side of ['right', 'left'] as const) {
      expect(distance(placed.arms[side].wrist, dollWrists[side])).toBeLessThan(HAND_TOLERANCE_METRES);
      expect(distance(placed.arms[side].shoulder, look.shoulders[side])).toBeLessThan(EXACT);
    }
    const { at, turn } = clip.held!;
    expect(distance(placed.seat!.at, dollPoint('hand.R', at))).toBeLessThan(HAND_TOLERANCE_METRES);
    const hand = doll.get('hand.R')!;
    const heldAxes: Vec3[] = [
      [0, 0, 1],
      [0, 1, 0],
    ];
    for (const axis of heldAxes) {
      const seated = halfTurned(mulMV(hand.r, rotateVector(turn, axis)));
      expect(distance(rotateVector(placed.seat!.turn, axis), seated)).toBeLessThan(EXACT);
    }
  });

  it('turns each placed segment so the arm model meets its placed joints under look pitch and lean', () => {
    const { stance } = posedGuard('twohand');
    const look = playerLookPose({
      figure,
      models,
      pitch: -0.4,
      stance: 'crouching',
      lean: { offsetMetres: 0.1, rollRadians: 0.2 },
      upperBody: stance.upperBody,
    });
    const placed = placeWieldHold(stance, look);
    const arm = models.get(figure.limbs.rightArm.model)!.anchors!;
    const { upper, fore, hand } = figure.armRig;
    /** Where a segment turned by `turn` from joint `start` puts the next anchor of the arm model. */
    const next = (start: Vec3, turn: Quaternion, from: string, to: string): Vec3 =>
      add(start, rotateVector(turn, sub(arm[to]!, arm[from]!)));
    for (const side of ['right', 'left'] as const) {
      const { shoulder, elbow, wrist, grip } = placed.arms[side];
      const turns = placed.arms[side];
      expect(distance(shoulder, look.shoulders[side])).toBeLessThan(EXACT);
      expect(distance(next(shoulder, turns.upper, upper.pivot, fore.pivot), elbow)).toBeLessThan(EXACT);
      expect(distance(next(elbow, turns.fore, fore.pivot, hand.pivot), wrist)).toBeLessThan(EXACT);
      expect(distance(next(wrist, turns.hand, hand.pivot, figure.armRig.grip), grip)).toBeLessThan(EXACT);
    }
  });

  it('carries the eye with the clip head while the hips stay', () => {
    const { dollPoint, look } = posedGuard('onehand');
    const [left, right] = figure.body.eyes.map((eye) => models.get(figure.body.model)!.anchors![eye]!);
    const midpoint = left!.map((value, axis) => (value + right![axis]!) / 2) as Vec3;
    expect(distance(look.eye, dollPoint('head', midpoint))).toBeLessThan(EXACT);
    const still = playerLookPose({ figure, models, pitch: 0, stance: 'standing' });
    expect(look.hip).toEqual(still.hip);
  });
});
