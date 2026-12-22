import { applyPose, composePoses, type RigidPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import type { Vec3 } from '@skelly/engine/world';

const yawed = (radians: number): RigidPose => {
  const [c, s] = [Math.cos(radians), Math.sin(radians)];
  return { rotation: [c, 0, s, 0, 1, 0, -s, 0, c], translation: [0, 0, 0] };
};

const tipped = (radians: number): RigidPose => {
  const [c, s] = [Math.cos(radians), Math.sin(radians)];
  return { rotation: [1, 0, 0, 0, c, -s, 0, s, c], translation: [0, 0, 0] };
};

/** The carry that turns a build about `about`, in metres, by `yaw` after tipping it by `tilt`, then moves it `by`. */
export const carriedAbout = (
  about: Readonly<Vec3>,
  { yaw = 0, tilt = 0, by = [0, 0, 0] }: { yaw?: number; tilt?: number; by?: Readonly<Vec3> },
): RigidPose => {
  const { rotation } = composePoses(yawed(yaw), tipped(tilt));
  const turned = applyPose({ rotation, translation: [0, 0, 0] }, about);
  return {
    rotation,
    translation: [about[0] + by[0] - turned[0], about[1] + by[1] - turned[1], about[2] + by[2] - turned[2]],
  };
};
