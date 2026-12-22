import {
  CENTRE_PIXELS,
  DriveLook,
  FREE_LOOK_SPEED,
  yawRangeAt,
} from '@skelly/presentation/internal/vehicle/driveLook.ts';
import { describe, expect, it } from 'vitest';

/** Small enough that every turn below stays inside the pitch limit. */
const RADIANS_PER_PIXEL = 0.001;
const FRAME_SECONDS = 1 / 60;
const MOVING = FREE_LOOK_SPEED * 3;
const CLOSE = 9;

const settled = (look: DriveLook, speed: number, seconds = 10): DriveLook => {
  for (let at = 0; at < seconds; at += FRAME_SECONDS) {
    look.settle(speed, FRAME_SECONDS);
  }
  return look;
};

const angles = ({ yaw, pitch }: DriveLook) => ({ yaw, pitch });

/** A look the player pushed `out` pixels up from centre, then pulled `back` pixels towards it. */
const steeredBack = (out: number, back: number): DriveLook => {
  const look = new DriveLook(RADIANS_PER_PIXEL);
  look.turn(0, -out);
  look.turn(0, back);
  return look;
};

describe('drive free look', () => {
  it('stays where the player leaves it, stopped or moving', () => {
    for (const speed of [0, MOVING]) {
      const look = new DriveLook(RADIANS_PER_PIXEL);
      look.turn(-yawRangeAt(speed) / 2 / RADIANS_PER_PIXEL, -CENTRE_PIXELS / 2);
      const left = angles(look);

      expect(angles(settled(look, speed))).toEqual(left);
    }
  });

  it('eases smoothly into the exact centre once steered back inside the centre radius', () => {
    const look = steeredBack(2 * CENTRE_PIXELS, 1.5 * CENTRE_PIXELS);
    const before = Math.abs(look.pitch);
    look.settle(MOVING, FRAME_SECONDS);
    const after = Math.abs(look.pitch);

    expect(after).toBeLessThan(before);
    expect(after).toBeGreaterThan(0);
    expect(angles(settled(look, MOVING))).toEqual({ yaw: 0, pitch: 0 });
  });

  it('holds a look steered back but still outside the centre radius', () => {
    const look = steeredBack(3 * CENTRE_PIXELS, 1.5 * CENTRE_PIXELS);
    const left = angles(look);

    expect(angles(settled(look, MOVING))).toEqual(left);
  });

  it('never moves on its own at or under the free look speed, whatever the offset', () => {
    const looks = [
      () => steeredBack(2 * CENTRE_PIXELS, 1.5 * CENTRE_PIXELS),
      () => {
        const behind = new DriveLook(RADIANS_PER_PIXEL);
        behind.turn((Math.PI - 0.1) / RADIANS_PER_PIXEL, 0);
        return behind;
      },
    ];
    for (const speed of [0, FREE_LOOK_SPEED / 2, FREE_LOOK_SPEED]) {
      for (const lookOf of looks) {
        const look = lookOf();
        const left = angles(look);

        expect(angles(settled(look, speed))).toEqual(left);
      }
    }
  });

  it('allows a full circle at or under the free look speed and a range that narrows with speed above it', () => {
    const speeds = [FREE_LOOK_SPEED * 2, FREE_LOOK_SPEED * 10, FREE_LOOK_SPEED * 30, FREE_LOOK_SPEED * 50];
    const ranges = speeds.map(yawRangeAt);

    expect(yawRangeAt(0)).toBe(Math.PI);
    expect(yawRangeAt(FREE_LOOK_SPEED)).toBe(Math.PI);
    for (const [index, range] of ranges.entries()) {
      expect(range).toBeLessThan(index === 0 ? Math.PI : ranges[index - 1]!);
      expect(range).toBeGreaterThan(0);
    }
  });

  it('eases a look outside the speed’s range back inside it, on either side', () => {
    for (const side of [1, -1]) {
      for (const speed of [FREE_LOOK_SPEED * 2, FREE_LOOK_SPEED * 30]) {
        const range = yawRangeAt(speed);
        const outside = (range + Math.PI) / 2;
        const look = new DriveLook(RADIANS_PER_PIXEL);
        look.turn((-side * outside) / RADIANS_PER_PIXEL, 0);
        look.settle(speed, FRAME_SECONDS);
        const afterOneFrame = Math.abs(look.yaw);

        expect(afterOneFrame).toBeGreaterThan(range);
        expect(afterOneFrame).toBeLessThan(outside);
        expect(Math.sign(settled(look, speed).yaw)).toBe(side);
        expect(Math.abs(look.yaw)).toBeCloseTo(range, CLOSE);
      }
    }
  });
});
