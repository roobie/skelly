import type { BlockEntities, CableEnd } from './blockEntities.ts';
import type { CableParts } from './furniturePick.ts';
import type { Inventory } from './inventory.ts';
import { savedItemTree } from './itemTree.ts';
import { plugBoxes, socketBoxes } from './powerInstruments.ts';
import type { SaveSnapshot } from './saveState.ts';

/** A socket holds one plug: the lead's, or one end of a laid cable. */
const claimSockets = (entities: BlockEntities): void => {
  const claimed = new Set<string>();
  const claim = ({ piece, socket }: CableEnd): void => {
    const entity = entities.byUid(piece);
    const key = `${piece}:${socket}`;
    if (!entity || socket >= entities.socketCount(entity) || claimed.has(key)) {
      throw new Error('A saved cable end has no free socket');
    }
    claimed.add(key);
  };
  for (const host of entities.cabled()) {
    if (host.lead) {
      claim({ piece: host.uid, socket: host.lead.socket });
    }
    for (const { socket, to } of host.cables ?? []) {
      if (to) {
        claim({ piece: host.uid, socket });
        claim(to);
      }
    }
  }
};

/** The one lead is a standing piece's, and its coil is in a hand. */
const checkLead = (inventory: Inventory): void => {
  const { entities, hands, registry } = inventory;
  const leads = entities.cabled().filter(({ lead }) => lead);
  if (leads.length > 1) {
    throw new Error('A save holds more than one cable lead');
  }
  for (const entity of leads) {
    const { itemUid } = entity.lead!;
    const coil = Object.values(hands).find((item) => item?.uid === itemUid);
    if (!(entities.stands(entity) && coil && registry.items.get(coil.type)?.cable)) {
      throw new Error('A saved cable lead needs a standing piece and its coil in a hand');
    }
  }
};

/** A remote pairs one box. A pairing to a remote that is gone stays, inert, while its uid was once issued. */
const checkPairings = (inventory: Inventory, snapshot: SaveSnapshot): void => {
  const boxes = [...inventory.entities.records].filter((entity) => entity.pairedRemote !== undefined);
  if (boxes.length === 0) {
    return;
  }
  const items = new Map(
    [
      ...savedItemTree(snapshot.character.inventory, inventory.vehicles.completed(snapshot.world.vehicles), undefined, {
        rubble: snapshot.world.rubble,
        actors: snapshot.world.actors.actors,
      }),
    ].map(({ item }) => [item.uid, item.type]),
  );
  const paired = new Set<number>();
  for (const { pairedRemote } of boxes) {
    const uid = pairedRemote!;
    const type = items.get(uid);
    const sound =
      type === undefined ? uid < snapshot.character.inventory.nextItemUid : inventory.registry.items.get(type)?.remote;
    if (paired.has(uid) || !sound) {
      throw new Error('A saved remote pairing is invalid');
    }
    paired.add(uid);
  }
};

/** What plugs and pairings say of each other and of items, checked once every piece and item is restored. */
export const assertCableReferences = (inventory: Inventory, snapshot: SaveSnapshot): void => {
  claimSockets(inventory.entities);
  checkLead(inventory);
  checkPairings(inventory, snapshot);
};

/**
 * The pick boxes of a standing piece's sockets and plugs, from content and pose alone, so what is picked never depends
 * on what is drawn. Lengths in blocks of `blockSize` metres.
 */
export const cablePartsOf =
  (inventory: Inventory, blockSize: number): CableParts =>
  (entity) => {
    const { entities, registry } = inventory;
    const furniture = entities.defOf(entity);
    if (!(furniture.power?.sockets && entities.stands(entity))) {
      return [];
    }
    const sockets = socketBoxes(entity, furniture);
    return sockets.map((box, socket) => {
      const plug = entities.plugAt(entity, socket);
      if (!plug) {
        return { part: `socket:${socket}`, box };
      }
      const item = plug.kind === 'lead' ? inventory.itemByUid(plug.itemUid)! : plug.cable.item;
      const look = registry.items.get(item.type)!.cable!.look.plug;
      const length = Math.max(...look.map(({ position, size }) => position[2] + size[2])) / blockSize;
      const half =
        Math.max(
          ...look.flatMap(({ position, size }) => [0, 1].map((a) => Math.max(-position[a]!, position[a]! + size[a]!))),
        ) / blockSize;
      return { part: `plug:${socket}`, box: plugBoxes(entity, furniture, length, half)[socket]! };
    });
  };
