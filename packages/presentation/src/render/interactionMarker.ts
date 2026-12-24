import type { FurnitureDef } from '@skelly/engine/content';
import type { InteractionTarget } from '@skelly/engine/sim';
import {
  type BlockEntity,
  type Body,
  type CableParts,
  CHARGER_START_PART,
  chargerStartBoxes,
  FILLER_PART,
  fillerBoxes,
  POWER_SWITCH_PART,
  powerSwitchBoxes,
  type WorldBox,
} from '@skelly/engine/world';
import type { ModelBox } from '@skelly/thing-core/schema';
import type { FurnitureMeshes } from './furniture.ts';
import type { PileMeshes } from './piles.ts';

/** Spatial HUD aid; consumes the display and pick owners rather than choosing another target. */
export const markInteractionTarget = (
  target: InteractionTarget | undefined,
  enabled: boolean,
  services: {
    readonly furniture: FurnitureMeshes;
    readonly piles: PileMeshes;
    readonly definition: (entity: BlockEntity) => FurnitureDef;
    readonly body: (id: number) => Pick<Body, 'pos' | 'halfWidth' | 'height'> | undefined;
    readonly deadBody?: (id: number) => Pick<Body, 'pos' | 'halfWidth' | 'height'> | undefined;
    /**
     * A fitted part's pick boxes in world metres, or the kit's in its `slot`: the same boxes the pick used.
     */
    readonly vehiclePart?: (vehicleId: number, fittingId: string, slot?: string) => readonly ModelBox[] | undefined;
    /** A doorway of the player's own seat in world metres: its clear volume and the parts that shut it. */
    readonly doorway?: (target: Extract<InteractionTarget, { kind: 'doorway' }>) => readonly ModelBox[] | undefined;
    /** The bounds of a filler cap in world metres. */
    readonly vehicleFiller?: (vehicleId: number, fittingId: string, port: string) => ModelBox | undefined;
    /** The sockets and plugs of a piece, as the pick saw them. */
    readonly cableParts: CableParts;
    readonly blockSize: number;
  },
): void => {
  const { furniture, piles, blockSize: s } = services;
  if (!enabled) {
    furniture.mark(undefined);
    return;
  }
  const controlBoxes = (): readonly WorldBox[] => {
    if (target?.kind !== 'furniture') {
      return [];
    }
    const definition = services.definition(target.entity);
    if (target.part === POWER_SWITCH_PART) {
      return powerSwitchBoxes(target.entity, definition);
    }
    if (target.part === CHARGER_START_PART) {
      return chargerStartBoxes(target.entity, definition);
    }
    if (target.part === FILLER_PART) {
      return fillerBoxes(target.entity, definition);
    }
    return services
      .cableParts(target.entity)
      .filter(({ part }) => part === target.part)
      .map(({ box }) => box);
  };
  const boxesOfControl = controlBoxes();
  if (target?.kind === 'furniture' && boxesOfControl.length > 0) {
    markBoxes(furniture, `${target.part}:${target.entity.uid}`, boxesOfControl, s);
    return;
  }
  if (target?.kind === 'furniture') {
    furniture.mark(target.entity, services.definition(target.entity));
    return;
  }
  if (target?.kind === 'item') {
    const bounds = piles.boundsFor(target.item.uid);
    if (bounds) {
      furniture.markBounds(`item:${target.item.uid}`, bounds.position, bounds.size);
      return;
    }
  }
  const markedBody = bodyTarget(target, services);
  if (markedBody) {
    const { body, id } = markedBody;
    const [x, y, z] = body.pos;
    const width = body.halfWidth * 2 * s;
    furniture.markBounds(`body:${id}`, [x * s, (y + body.height / 2) * s, z * s], [width, body.height * s, width]);
    return;
  }
  if (target?.kind === 'vehicle' && markVehicleTarget(target, services)) {
    return;
  }
  const opening = target?.kind === 'doorway' ? services.doorway?.(target) : undefined;
  if (target?.kind === 'doorway' && opening) {
    markBoxes(furniture, `doorway:${target.vehicleId}:${target.owner}:${target.opening}`, opening, 1);
    return;
  }
  furniture.mark(undefined);
};

/** Marks the aimed cap, else the aimed part; answers whether either had boxes. */
const markVehicleTarget = (
  { vehicleId, fittingId, slot, filler }: Extract<InteractionTarget, { kind: 'vehicle' }>,
  {
    furniture,
    vehiclePart,
    vehicleFiller,
  }: Pick<Parameters<typeof markInteractionTarget>[2], 'furniture' | 'vehiclePart' | 'vehicleFiller'>,
): boolean => {
  const cap = filler && vehicleFiller?.(vehicleId, fittingId, filler.port);
  if (cap) {
    markBoxes(furniture, `filler:${vehicleId}:${fittingId}:${filler.port}`, [cap], 1);
    return true;
  }
  const boxes = vehiclePart?.(vehicleId, fittingId, slot);
  if (!boxes?.length) {
    return false;
  }
  const kit = slot === undefined ? '' : `:${slot}`;
  markBoxes(furniture, `vehicle:${vehicleId}:${fittingId}${kit}`, boxes, 1);
  return true;
};

const bodyTarget = (
  target: InteractionTarget | undefined,
  services: Pick<Parameters<typeof markInteractionTarget>[2], 'body' | 'deadBody'>,
): { id: number; body: Pick<Body, 'pos' | 'halfWidth' | 'height'> } | undefined => {
  if (target?.kind === 'body') {
    const body = services.body(target.id);
    return body && { id: target.id, body };
  }
  if (target?.kind === 'deadBody') {
    const body = services.deadBody?.(target.id);
    return body && { id: target.id, body };
  }
  return undefined;
};

/** Outlines the bounds of a part picked by its own boxes, which stand in units of `scale` metres. */
const markBoxes = (
  furniture: FurnitureMeshes,
  key: string,
  boxes: readonly Pick<ModelBox, 'min' | 'max'>[],
  scale: number,
): void => {
  const min = [0, 1, 2].map((axis) => Math.min(...boxes.map((box) => box.min[axis]!)) * scale);
  const max = [0, 1, 2].map((axis) => Math.max(...boxes.map((box) => box.max[axis]!)) * scale);
  furniture.markBounds(
    key,
    [0, 1, 2].map((axis) => (min[axis]! + max[axis]!) / 2) as [number, number, number],
    [0, 1, 2].map((axis) => max[axis]! - min[axis]!) as [number, number, number],
  );
};
