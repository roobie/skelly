// What a cable's length does to it after the fact: the lead pulls out, an over-stretched laid cable comes out of both
// sockets, and a coil that came out waits for floor (`packages/deadvox/docs/electricity.md`, "Cable").

import type { Vec3 } from '../core/coords.ts';
import { coilDrop, type FurnitureMover } from '../core/furnitureMove.ts';
import type { SitePower } from '../core/sitePower.ts';

export interface CableSpansOptions {
  /** Without power there are no sockets, and so nothing to do. */
  readonly power: SitePower | undefined;
  /** The mover a drop is planned with; its terrain is solid where a column has not arrived. */
  readonly mover: () => FurnitureMover;
  /** Where the lead's coil end is (`src/core/sitePower.ts`, `leadAnchor`). */
  readonly anchor: () => Readonly<Vec3>;
}

export const createCableSpans = ({ power, mover, anchor }: CableSpansOptions) => {
  const pullOutLead = (): void => {
    const { inventory } = mover();
    const { entities } = inventory;
    const plugged = entities.leadPiece();
    const point = plugged && entities.socketPoint(plugged.entity, plugged.lead.socket);
    if (!(plugged && point)) {
      return;
    }
    const item = inventory.itemByUid(plugged.lead.itemUid)!;
    if (!power!.cableSpans(item.type, point, anchor())) {
      entities.clearLead(plugged.entity);
      entities.emitCable('snap', plugged.entity, plugged.lead.socket, item);
    }
  };

  /** An end with no standing pose, carried or gone, is dead and left alone. */
  const unlayStretched = (): void => {
    const { entities } = mover().inventory;
    for (const host of entities.cabled()) {
      for (const { item, socket, to } of host.cables ?? []) {
        const far = to && entities.byUid(to.piece);
        const near = entities.socketPoint(host, socket);
        const other = far && entities.socketPoint(far, to.socket);
        if (near && other && !power!.cableSpans(item.type, near, other)) {
          entities.loosenCable(host, item.uid);
          entities.emitCable('snap', far!, to.socket, item);
        }
      }
    }
  };

  const layCoils = (): void => {
    const { inventory } = mover();
    const { entities } = inventory;
    for (const host of entities.cabled()) {
      for (const { item, to } of host.cables ?? []) {
        const move = to === undefined && entities.stands(host) ? coilDrop(mover(), host, item) : undefined;
        if (move) {
          entities.takeCable(host, item.uid);
          inventory.landLoose([move]);
        }
      }
    }
  };

  return (): void => {
    if (!power) {
      return;
    }
    pullOutLead();
    unlayStretched();
    layCoils();
  };
};
