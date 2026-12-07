// biome-ignore-all lint/suspicious/noMisplacedAssertion: the shared arm-length assertion is called only by tests.

import type { ArmRigDef, ArmSegment } from '@skelly/engine/content';
import { BoxGeometry, Mesh, Object3D, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import {
  ARM_NODE,
  type ArmRig,
  type ArmRigSegmentModel,
  type ArmTarget,
  buildArmRig,
  mountArmSegments,
  solveArmRig,
} from '../src/render/armRig.ts';

const rigOf = (upperLength: number, foreLength: number): ArmRig => ({
  side: 'right',
  shoulder: new Object3D(),
  elbow: new Object3D(),
  hand: new Object3D(),
  upperLength,
  foreLength,
  upperSegment: new Vector3(0, -upperLength, 0),
  foreSegment: new Vector3(0, -foreLength, 0),
  gripFromWrist: new Vector3(0.01, 0.03, 0.02),
});

const target = (grip: Vector3, handFrame?: Quaternion): ArmTarget => ({
  shoulder: new Vector3(0.3, -0.55, 0.05),
  grip,
  ...(handFrame ? { handFrame } : {}),
  bendSide: new Vector3(1, 0, 0),
  up: new Vector3(0, 1, 0),
});

/** Where the solved hand frame puts the wrist. */
const wristOf = (rig: ArmRig, at: ArmTarget, hand: Quaternion): Vector3 =>
  at.grip.clone().sub(rig.gripFromWrist.clone().applyQuaternion(hand));

/** Both segments meet the pinned shoulder and wrist, and every rotation stays a unit quaternion. */
const expectIntactArm = (rig: ArmRig, at: ArmTarget): void => {
  const solved = solveArmRig(rig, at);
  const wrist = wristOf(rig, at, solved.hand);
  expect(solved.shoulder.distanceTo(at.shoulder)).toBeLessThan(1e-9);
  expect(solved.elbow.distanceTo(solved.shoulder)).toBeCloseTo(rig.upperLength * solved.upperScale, 6);
  expect(wrist.distanceTo(solved.elbow)).toBeCloseTo(rig.foreLength * solved.foreScale, 6);
  for (const rotation of [solved.upper, solved.fore, solved.hand]) {
    expect(rotation.length()).toBeCloseTo(1, 6);
  }
};

describe('mountArmSegments', () => {
  const rig = {
    upper: { parts: ['upper'], pivot: 'shoulder' },
    fore: { parts: ['fore'], pivot: 'elbow' },
    hand: { parts: ['palm'], pivot: 'wrist' },
    fingers: { parts: ['finger'], pivot: 'knuckles' },
    thumb: {
      parts: ['thumb'],
      pivot: 'thumbRoot',
      mount: { model: 'thumb', anchor: 'thumbRoot', turn: [0, 0, Math.SQRT1_2, Math.SQRT1_2] },
    },
  } as ArmRigDef;
  /** The thumb's tip, one unit down its own model, once mounted on a `side` arm. */
  const mountedThumbTip = (side: 'right' | 'left'): Vector3 => {
    const arm = new Object3D();
    const thumb = new Object3D();
    mountArmSegments(
      { definition: { anchors: { thumbRoot: [1, 2, 3] } }, scene: arm },
      rig,
      new Map([['thumb', { definition: { anchors: { thumbRoot: [0, 0, 0] } }, scene: thumb }]]),
      side,
    );
    expect(thumb.parent).toBe(arm);
    arm.updateMatrixWorld(true);
    return thumb.localToWorld(new Vector3(0, -1, 0));
  };

  it('mounts a segment from a second model at the arm anchor in its authored frame', () => {
    expect(
      mountedThumbTip('right')
        .toArray()
        .map((value) => Number(value.toFixed(6))),
    ).toEqual([2, 2, 3]);
  });

  it('mirrors a mounted segment across the palm on the left arm, so a left thumb sits on the left palm', () => {
    expect(
      mountedThumbTip('left')
        .toArray()
        .map((value) => Number(value.toFixed(6))),
    ).toEqual([-2, 2, 3]);
  });
});

describe('buildArmRig', () => {
  /** An arm with one part per segment and a thumb model, its root half a unit up its own y, mounted turned a quarter. */
  const armWithMountedThumb = (): ArmRigSegmentModel & {
    segments: ReadonlyMap<ArmSegment, ArmRigSegmentModel>;
  } => {
    const partOf = (part: string): Mesh => {
      const mesh = new Mesh(new BoxGeometry(0.1, 0.1, 0.1));
      mesh.userData.part = part;
      return mesh;
    };
    const arm = new Object3D();
    arm.add(partOf('upper'), partOf('fore'), partOf('palm'), partOf('finger'));
    const thumb = new Object3D();
    thumb.add(partOf('thumb'));
    return {
      definition: {
        anchors: {
          shoulder: [0, 0, 0],
          elbow: [0, -0.3, 0],
          wrist: [0, -0.55, 0],
          knuckles: [0, -0.65, 0],
          grip: [0, -0.6, 0],
          thumbRoot: [0.02, -0.57, 0.03],
        },
      },
      scene: arm,
      segments: new Map([['thumb', { definition: { anchors: { thumbRoot: [0, 0.5, 0] } }, scene: thumb }]]),
    };
  };
  const rig = {
    upper: { parts: ['upper'], pivot: 'shoulder' },
    fore: { parts: ['fore'], pivot: 'elbow' },
    hand: { parts: ['palm'], pivot: 'wrist' },
    fingers: { parts: ['finger'], pivot: 'knuckles' },
    thumb: {
      parts: ['thumb'],
      pivot: 'thumbRoot',
      mount: { model: 'thumb', anchor: 'thumbRoot', turn: [0, 0, Math.SQRT1_2, Math.SQRT1_2] },
    },
    grip: 'grip',
  } as unknown as ArmRigDef;
  const open = { fingersDegrees: 0, thumbAcrossDegrees: 0, thumbInDegrees: 0 };
  /** The thumb pivot, from the wrist in the arm model's frame, of a `side` arm. */
  const thumbPivot = (side: 'right' | 'left'): Vector3 => {
    const built = buildArmRig(armWithMountedThumb(), rig, side, open);
    const thumb = built.hand.getObjectByName(ARM_NODE.thumb)!;
    return thumb.position.clone();
  };

  it('turns a left thumb about its own root mirrored onto the left palm', () => {
    const right = thumbPivot('right');
    const left = thumbPivot('left');
    // The mounted root stands at the arm's anchor plus the thumb root turned a quarter about z: half a unit in -x.
    expect(right.toArray().map((value) => Number(value.toFixed(6)))).toEqual([-0.48, -0.02, 0.03]);
    expect(left.toArray().map((value) => Number(value.toFixed(6)))).toEqual([0.48, -0.02, 0.03]);
  });
});

describe('solveArmRig', () => {
  it('redistributes segment length without moving the shoulder for a grip inside folded reach', () => {
    for (const rig of [rigOf(0.3, 0.2), rigOf(0.2, 0.3)]) {
      const near = target(new Vector3(0.3, -0.6, 0.05));
      expect(near.grip.distanceTo(near.shoulder)).toBeLessThan(Math.abs(rig.upperLength - rig.foreLength));
      expectIntactArm(rig, near);
      expectIntactArm(rig, target(near.grip, new Quaternion()));
    }
  });

  it('keeps joints connected and rotations finite for a wrist on the shoulder', () => {
    const { shoulder } = target(new Vector3());
    const frame = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 3);
    for (const rig of [rigOf(0.3, 0.2), rigOf(0.25, 0.25)]) {
      // A fixed hand frame puts the grip one rotated wrist-to-grip offset past the shoulder.
      const fixed = target(shoulder.clone().add(rig.gripFromWrist.clone().applyQuaternion(frame)), frame);
      expect(wristOf(rig, fixed, solveArmRig(rig, fixed).hand).distanceTo(shoulder)).toBeLessThan(1e-9);
      expectIntactArm(rig, fixed);
      // A free hand frame: no offset, so the grip itself is the wrist.
      const bare: ArmRig = { ...rig, gripFromWrist: new Vector3() };
      const onShoulder = target(shoulder.clone());
      expect(wristOf(bare, onShoulder, solveArmRig(bare, onShoulder).hand).distanceTo(shoulder)).toBeLessThan(1e-9);
      expectIntactArm(bare, onShoulder);
    }
  });

  it('stretches an unreachable arm along its segments without moving its shoulder', () => {
    const rig = rigOf(0.3, 0.2);
    const at = target(new Vector3(0.1, -0.5, -1.3), new Quaternion());
    expectIntactArm(rig, at);
    const solved = solveArmRig(rig, at);
    expect(solved.upperScale).toBeGreaterThan(1);
    expect(solved.upperScale).toBeCloseTo(solved.foreScale, 6);
  });

  it('lays a segment whose joint stands off the line below its pivot onto the solved joints, stretched or not', () => {
    const upperSegment = new Vector3(0.01, -0.3, -0.02);
    const foreSegment = new Vector3(-0.005, -0.2, 0.015);
    const laid: ArmRig = { ...rigOf(upperSegment.length(), foreSegment.length()), upperSegment, foreSegment };
    for (const grip of [new Vector3(0.1, -0.5, -0.3), new Vector3(0.1, -0.5, -1.3)]) {
      const at = target(grip, new Quaternion());
      const solved = solveArmRig(laid, at);
      const drawn = (segment: Vector3, scale: number, turn: Quaternion) =>
        new Vector3(segment.x, segment.y * scale, segment.z).applyQuaternion(turn);
      const elbow = solved.shoulder.clone().add(drawn(laid.upperSegment, solved.upperScale, solved.upper));
      expect(elbow.distanceTo(solved.elbow)).toBeLessThan(1e-9);
      const wrist = elbow.add(drawn(laid.foreSegment, solved.foreScale, solved.fore));
      expect(wrist.distanceTo(wristOf(laid, at, solved.hand))).toBeLessThan(1e-9);
    }
  });

  it('keeps both segment lengths with the shoulder in place for an ordinary reachable grip', () => {
    const rig = rigOf(0.3, 0.2);
    const at = target(new Vector3(0.1, -0.5, -0.3));
    expectIntactArm(rig, at);
    const solved = solveArmRig(rig, at);
    expect(solved.upperScale).toBe(1);
    expect(solved.foreScale).toBe(1);
  });
});
