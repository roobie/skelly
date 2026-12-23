import type { Inventory } from '@skelly/engine/inventory';

/** Presentation estimates: how strongly a remote's lamp glows, and how long it stays bright after a press that worked. */
const BLINK = 4;
const IN_RANGE = 0.5;
const BLINK_REAL_SECONDS = 0.3;

/** How strongly the lamp of each held remote glows, by the remote's uid; a remote left out is dark. */
export type RemoteLamps = ReadonlyMap<number, number>;

/**
 * Lights the held remotes' lamps: bright for a moment after a press that reached the box or a pairing, faint while the
 * paired box is in range, and dark otherwise, so a press that reached nothing shows nothing.
 */
export const createRemoteLamps = (inventory: Inventory, inRange: (remoteUid: number) => boolean) => {
  const events = inventory.entities.cableEvents.reader();
  /** When each blinking remote's lamp stops, on this owner's own real clock. */
  const brightUntil = new Map<number, number>();
  let now = 0;
  const glowOf = (uid: number): number => {
    if ((brightUntil.get(uid) ?? 0) > now) {
      return BLINK;
    }
    return inRange(uid) ? IN_RANGE : 0;
  };
  return (dt: number): RemoteLamps => {
    now += Math.max(0, dt);
    for (const { kind, itemUid } of events.read()) {
      if (kind === 'relay' || kind === 'paired') {
        brightUntil.set(itemUid, now + BLINK_REAL_SECONDS);
      }
    }
    const remotes = Object.values(inventory.hands).filter(
      (item) => item && inventory.registry.items.get(item.type)?.remote,
    );
    return new Map(remotes.map((item) => [item!.uid, glowOf(item!.uid)]));
  };
};
