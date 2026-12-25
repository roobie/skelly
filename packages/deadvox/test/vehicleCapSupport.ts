/** Where a filler cap is on a built vehicle, for a test that aims at one or stands by it. */

import type { Registry } from '@skelly/engine/content';
import type { Session } from '@skelly/engine/session';
import { applyPose, vehicleFillers } from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';

type Point = Parameters<typeof applyPose>[1];

/** The middle of the face of the cap that fills `tankFittingId`, and which ways are out of it and up, in metres. */
export const capFaceOf = (
  { inventory, vehicleParts }: Session,
  content: Registry,
  vehicleId: number,
  tankFittingId: string,
) => {
  const parts = vehicleParts.partsOf(vehicleId);
  const cap = vehicleFillers(content, inventory.vehicles.get(vehicleId)!, parts).find(
    ({ tankId }) => tankId === tankFittingId,
  )!;
  const part = parts.find((own) => own.fittingId === cap.fittingId)!;
  const { frame, envelope } = content.models.get(part.model!)!.fillers!.find(({ id }) => id === cap.port)!;
  const mirrored = ([x, y, z]: Readonly<Point>): Point => [part.transform.mirror ? -x : x, y, z];
  const turned = (axis: Readonly<Point>): Vec3 => {
    const [from, to] = [applyPose(cap.pose, [0, 0, 0]), applyPose(cap.pose, mirrored(axis))];
    return to.map((value, i) => value - from[i]!) as Vec3;
  };
  return {
    cap,
    face: applyPose(cap.pose, mirrored(frame.position)),
    out: turned(frame.normal),
    up: turned(frame.up),
    height: envelope.max[1] - envelope.min[1],
  };
};
