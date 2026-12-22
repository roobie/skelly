import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import type { Item } from '@skelly/engine/inventory';
import type { SaveContentQuery } from '@skelly/engine/save';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import type { BlockEntity, Vec3 } from '@skelly/engine/world';
import { contentLookup as lookupSaveContent } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { fixtureReentry } from './fixtures/debugStarts.ts';
import {
  arrange,
  authoredBox,
  builderOf,
  CABLE,
  device,
  devices,
  fixture,
  generator,
  JOB_SECONDS,
  lampType,
  plantLamp,
  REMOTE,
  registry,
  SHORT_CABLE,
  SHORT_REMOTE,
  SLOW_CABLE,
  SLOW_REMOTE,
  SWITCH_BOX_BUILD,
  shedLamp,
  TIGHT_CABLE,
} from './powerCableFixture.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

type Fixture = ReturnType<typeof fixture>;
const withBox = [...devices, authoredBox];

const roundTrip = async (f: Fixture, placements = devices) => {
  // The fixture's own cables and remotes are content too.
  const contentLookup = (...query: SaveContentQuery) => lookupSaveContent(registry, ...query);
  const decoded = await decodeSave(await encodeFixture(f.snapshot()), { version: formatVersion, contentLookup });
  return fixture(decoded.snapshot, undefined, placements);
};
/** How many places in the world hold this uid: every item root and every cable record. */
const places = (f: Fixture, uid: number) =>
  [...f.session.inventory.items()].filter(({ item }) => item.uid === uid).length;
const socketsFree = (f: Fixture, ...pieces: BlockEntity[]) =>
  pieces.every((piece) => [0, 1].every((socket) => !f.session.entities.plugAt(piece, socket)));
/** Walks until the lead pulls out, or a second has passed for each of a few steps. */
const walkUntil = (f: Fixture, done: () => boolean) => {
  for (let step = 0; step < 60 && !done(); step++) {
    f.walkHome(f.piece(generator), 0.1);
  }
};
/** Walls off, or frees again, the eight cells around a piece's own. */
const wallAround = (f: Fixture, [x, y, z]: Vec3, solid = true) => {
  for (const dx of [-1, 0, 1]) {
    for (const dz of [-1, 0, 1]) {
      if (dx !== 0 || dz !== 0) {
        f.wall([x + dx, y, z + dz], solid);
      }
    }
  }
};

describe('plugging a held coil', () => {
  it('records a lead after the held job and keeps the coil in hand, then lays it at the second piece', () => {
    const f = fixture();
    const cable = f.holdCable();
    const from = f.piece(generator);
    const to = f.piece(shedLamp);
    expect(f.plug(from, 'right', 'socket:1')).toBeUndefined();
    expect(f.session.entities.leadPiece()).toMatchObject({ entity: from, lead: { socket: 1, itemUid: cable.uid } });
    expect(f.session.inventory.hands.right).toBe(cable);
    expect(f.plug(to)).toBeUndefined();
    expect(f.session.entities.leadPiece()).toBeUndefined();
    expect(f.session.inventory.hands.right).toBeUndefined();
    expect(f.endOf(cable.uid, 'host')).toEqual({ entity: from, socket: 1 });
    expect(f.endOf(cable.uid, 'far')).toEqual({ entity: to, socket: 0 });
    expect(places(f, cable.uid)).toBe(1);
  });

  it('plugs nothing when use is released before the job ends', () => {
    const f = fixture();
    const cable = f.holdCable();
    arrange(f.session.cables.pressCable('right', cable, f.piece(generator), undefined), 'press');
    f.session.cables.releaseUnheld(() => false);
    f.finish();
    expect(f.session.entities.leadPiece()).toBeUndefined();
  });

  it('plugs nothing when the player leaves reach before the job ends', () => {
    const f = fixture();
    const cable = f.holdCable();
    const piece = f.piece(shedLamp);
    arrange(f.session.cables.pressCable('right', cable, piece, undefined), 'press');
    f.walkHome(piece);
    expect(f.session.inventory.canReachEntity(piece)).toBe(false);
    f.finish();
    expect(f.session.entities.leadPiece()).toBeUndefined();
  });

  it("acts with the pressed hand's coil, refusing a second coil while a lead is out", () => {
    const f = fixture();
    const right = f.holdCable(CABLE, 'right');
    const left = f.holdCable(CABLE, 'left');
    arrange(f.plug(f.piece(generator), 'left'), 'plug with the left coil');
    expect(f.plug(f.piece(shedLamp), 'right')).toBe(coreMessage(registry, 'cablePaidOut'));
    expect(f.session.entities.leadPiece()?.lead.itemUid).toBe(left.uid);
    expect(f.plug(f.piece(shedLamp), 'left')).toBeUndefined();
    expect(f.endOf(left.uid, 'far').entity).toBe(f.piece(shedLamp));
    expect(f.session.inventory.hands.right).toBe(right);
  });

  it('keeps the lead while the coil changes hands and drops it when the coil leaves them', () => {
    const f = fixture();
    const cable = f.holdCable();
    const piece = f.piece(generator);
    arrange(f.plug(piece), 'plug');
    f.session.inventory.move(cable, { kind: 'hand', side: 'left' });
    expect(f.session.inventory.hands.left).toBe(cable);
    expect(f.session.entities.leadPiece()?.lead.itemUid).toBe(cable.uid);
    f.session.inventory.move(cable, { kind: 'pile', pos: [5, 1, 5] });
    expect(f.session.inventory.locate(cable)?.kind).toBe('pile');
    expect(f.session.entities.leadPiece()).toBeUndefined();
    expect(socketsFree(f, piece)).toBe(true);
  });

  it('drops the lead of a coil another item swaps out of the hand', () => {
    const f = fixture();
    f.holdCable();
    arrange(f.plug(f.piece(generator)), 'plug');
    const other = f.session.inventory.create(REMOTE);
    f.session.inventory.add(other, { kind: 'pile', pos: [5, 1, 5] });
    f.session.inventory.move(other, { kind: 'hand', side: 'right' });
    expect(f.session.inventory.hands.right).toBe(other);
    expect(f.session.entities.leadPiece()).toBeUndefined();
  });

  it.each<[string, (f: Fixture, coil: Item) => unknown]>([
    ['thrown', (f, coil) => f.session.inventory.throwToPile(coil, 'right', { kind: 'pile', pos: [5, 1, 5] })],
    ['used up', (f, coil) => f.session.inventory.consume(coil)],
  ])('drops the lead of a coil that is %s', (_, letGo) => {
    const f = fixture();
    const cable = f.holdCable();
    const piece = f.piece(generator);
    arrange(f.plug(piece), 'plug');
    letGo(f, cable);
    expect(f.session.inventory.hands.right).toBeUndefined();
    expect(f.session.entities.leadPiece()).toBeUndefined();
    expect(socketsFree(f, piece)).toBe(true);
  });

  it('refuses a first end whose coil changed hands while its job ran', () => {
    const f = fixture();
    const cable = f.holdCable();
    arrange(f.session.cables.pressCable('right', cable, f.piece(generator), undefined), 'press');
    f.session.inventory.move(cable, { kind: 'hand', side: 'left' });
    f.finish();
    expect(f.session.entities.leadPiece()).toBeUndefined();
  });

  it('keeps a laid coil in its host against an inventory move', () => {
    const f = fixture();
    const { cable } = f.lay(generator, shedLamp);
    f.session.inventory.move(cable, { kind: 'hand', side: 'left' });
    expect(f.session.inventory.hands.left).toBeUndefined();
    expect(places(f, cable.uid)).toBe(1);
  });

  it('pulls the lead out when the player walks beyond the length, leaving the coil in hand', () => {
    const f = fixture();
    const cable = f.holdCable(SHORT_CABLE);
    const piece = f.piece(shedLamp);
    arrange(f.plug(piece), 'plug');
    expect(f.session.entities.leadPiece()).toBeDefined();
    walkUntil(f, () => !f.session.entities.leadPiece());
    expect(socketsFree(f, piece)).toBe(true);
    expect(f.session.inventory.hands.right).toBe(cable);
  });

  it('refuses a second end once the lead has pulled out while its job ran', () => {
    const f = fixture();
    const cable = f.holdCable(SLOW_CABLE);
    arrange(f.plug(f.piece(shedLamp)), 'plug');
    f.session.sim.scheduler.advance(JOB_SECONDS * 200);
    expect(f.session.entities.leadPiece()).toBeDefined();
    arrange(f.session.cables.pressCable('right', cable, f.piece(plantLamp), undefined), 'press the second end');
    walkUntil(f, () => !f.session.entities.leadPiece());
    expect(f.session.entities.leadPiece()).toBeUndefined();
    f.session.sim.scheduler.advance(JOB_SECONDS * 200);
    expect(f.session.entities.leadPiece()).toBeUndefined();
    expect(socketsFree(f, f.piece(shedLamp), f.piece(plantLamp))).toBe(true);
  });
});

describe('unplugging', () => {
  it.each(['host', 'far'] as const)('leaves a lead at the other end when the %s plug comes out', (end) => {
    const f = fixture();
    const { cable } = f.lay(generator, shedLamp);
    const pulled = f.endOf(cable.uid, end);
    const kept = f.endOf(cable.uid, end === 'host' ? 'far' : 'host');
    expect(f.unplug(pulled.entity, pulled.socket)).toBeUndefined();
    expect(f.session.entities.leadPiece()).toMatchObject({ entity: kept.entity, lead: { socket: kept.socket } });
    expect(f.session.inventory.hands.right).toBe(cable);
    expect(f.session.entities.plugAt(pulled.entity, pulled.socket)).toBeUndefined();
    expect(places(f, cable.uid)).toBe(1);
  });

  it('refuses a coil a two-handed item leaves no hand for', () => {
    const f = fixture();
    const { cable } = f.lay(generator, shedLamp);
    const bulky = [...registry.items.values()].find((def) => def.twoHanded)!.id;
    expect(f.session.inventory.add(f.session.inventory.create(bulky), { kind: 'hand', side: 'left' })).toBe(true);
    const at = f.endOf(cable.uid, 'far');
    expect(f.unplug(at.entity, at.socket)).toBeDefined();
    expect(f.endOf(cable.uid, 'far')).toEqual(at);
  });

  it('refuses when the end left in would be out of the coil’s length from the hand', () => {
    const f = fixture();
    const { cable } = f.lay(generator, shedLamp, SHORT_CABLE);
    const at = f.endOf(cable.uid, 'host');
    f.walkHome(f.piece(generator), 1.4);
    expect(f.session.inventory.canReachEntity(at.entity)).toBe(true);
    expect(f.unplug(at.entity, at.socket)).toBe(coreMessage(registry, 'cableTooShort'));
    expect(f.endOf(cable.uid, 'host')).toEqual(at);
  });

  it('gives a plug pulled on a ladder only to the free hand', () => {
    const ladder = { type: 'ladder', pos: [5, 1, 5] as Vec3, size: [1, 1, 1] as Vec3, facing: 'n' as const };
    const f = fixture(undefined, undefined, devices, {
      furniture: [...devices.map(({ entitySpec }) => entitySpec!), ladder],
    });
    const { cable } = f.lay(generator, shedLamp);
    const carried = f.holdCable();
    const from = f.piece(generator);
    const { socket } = f.endOf(cable.uid, 'host');
    arrange(f.session.grabLadder(f.piece(ladder)), 'grab the ladder');
    expect(f.session.ladderHold.on).toBe(true);
    // The off hand is empty, and only the ladder keeps the plug out of it.
    expect(f.session.inventory.hands.left).toBeUndefined();
    const admission = f.session.cables.unplugAdmission(from, socket);
    const refusal = f.unplug(from, socket);
    expect(refusal).toBeDefined();
    expect(admission).toEqual({ refusal });
    expect(f.endOf(cable.uid, 'host').socket).toBe(socket);
    f.session.inventory.move(carried, { kind: 'pile', pos: [5, 1, 5] });
    expect(f.unplug(from, socket)).toBeUndefined();
    expect(f.session.inventory.hands.right).toBe(cable);
  });

  it('changes nothing when the player leaves reach before the job ends', () => {
    const f = fixture();
    const { cable } = f.lay(generator, shedLamp);
    const at = f.endOf(cable.uid, 'far');
    arrange(
      f.session.cableControl({ operation: 'unplug', entityUid: at.entity.uid, itemUid: cable.uid, socket: at.socket }),
      'start the unplug',
    );
    f.walkHome(at.entity);
    expect(f.session.inventory.canReachEntity(at.entity)).toBe(false);
    f.finish();
    expect(f.endOf(cable.uid, 'far')).toEqual(at);
  });
});

/** A lamp standing on another, and the pieces to restore a world that has it. */
const stackedOn = ({ pos: [x, y, z], grid }: (typeof devices)[number]) => {
  const upper = device(lampType, [x, y + 1, z], grid);
  return { upper, placements: [...devices, upper] };
};

describe('a laid cable and its pieces', () => {
  it('coils on the floor once when a piece is set down beyond its length, freeing both sockets', () => {
    const f = fixture();
    const { cable } = f.lay(generator, shedLamp, SHORT_CABLE);
    f.session.sim.scheduler.advance(1);
    expect(f.endOf(cable.uid, 'far').entity).toBe(f.piece(shedLamp));
    f.move(generator, [2, 1, 3]);
    f.session.sim.scheduler.advance(1);
    expect(f.session.inventory.locate(cable)?.kind).toBe('pile');
    expect(places(f, cable.uid)).toBe(1);
    expect(socketsFree(f, f.piece(generator), f.piece(shedLamp))).toBe(true);
  });

  it('waits on its host while there is no floor for it, through a save, and lands once there is', async () => {
    const f = fixture();
    const { cable } = f.lay(shedLamp, generator, SHORT_CABLE);
    wallAround(f, shedLamp.pos);
    f.move(generator, [2, 1, 3]);
    f.session.sim.scheduler.advance(1);
    const host = f.piece(shedLamp);
    expect(socketsFree(f, host, f.piece(generator))).toBe(true);
    expect(host.cables?.map(({ item, to }) => [item.uid, to])).toEqual([[cable.uid, undefined]]);
    expect(f.session.removeFurniture(host)).toBeDefined();
    const restored = await roundTrip(f);
    wallAround(restored, shedLamp.pos);
    restored.session.sim.scheduler.advance(1);
    expect(places(restored, cable.uid)).toBe(1);
    expect(restored.piece(shedLamp).cables).toHaveLength(1);
    wallAround(restored, shedLamp.pos, false);
    restored.session.sim.scheduler.advance(1);
    expect(restored.piece(shedLamp).cables).toBeUndefined();
    expect(places(restored, cable.uid)).toBe(1);
  });

  /** A coil from the generator's second socket, waiting on it because no floor beside it is free. */
  const pending = () => {
    const f = fixture();
    const cable = f.holdCable(TIGHT_CABLE);
    arrange(f.plug(f.piece(generator), 'right', 'socket:1'), 'plug the first end');
    arrange(f.plug(f.piece(shedLamp)), 'plug the second end');
    wallAround(f, generator.pos);
    f.move(shedLamp, [7, 1, 7]);
    f.session.sim.scheduler.advance(1);
    return { f, cable, record: () => f.piece(generator).cables!.map(({ socket, to }) => [socket, to]) };
  };

  it('keeps a waiting coil on its own socket, which takes a new plug meanwhile', () => {
    const { f, record } = pending();
    f.holdCable();
    arrange(f.plug(f.piece(generator), 'right', 'socket:1'), 'plug into the freed socket');
    f.session.sim.scheduler.advance(1);
    expect(record()).toEqual([[1, undefined]]);
  });

  it('drops a waiting coil once when its host is ruined', async () => {
    const { f, cable } = pending();
    f.ruin(f.piece(generator));
    expect(places(f, cable.uid)).toBe(1);
    expect(f.session.inventory.locate(cable)?.kind).toBe('pile');
    expect(places(await roundTrip(f), cable.uid)).toBe(1);
  });

  it('is dead while an end is carried, through a save, and live again once set down within reach of it', async () => {
    const f = fixture();
    f.lay(generator, shedLamp);
    const fed = f.supply(shedLamp);
    arrange(f.session.liftFurniture(f.piece(shedLamp).uid), 'lift the piece');
    const restored = await roundTrip(f);
    const carried = restored.session.entities.carrying()!;
    expect(restored.power.control(carried)?.supply).not.toBe(fed);
    arrange(restored.session.placeFurniture(shedLamp.pos), 'set the piece down');
    restored.session.sim.scheduler.advance(1);
    expect(restored.supply(shedLamp)).toBe(fed);
  });

  it('cannot be taken apart at any end', () => {
    const f = fixture();
    f.lay(generator, shedLamp);
    f.holdCable();
    arrange(f.plug(f.piece(plantLamp)), 'plug a lead');
    for (const end of [generator, shedLamp, plantLamp]) {
      expect(f.session.removeFurniture(f.piece(end))).toBeDefined();
    }
  });

  it.each([
    ['its host', generator],
    ['its receiving piece', shedLamp],
  ])('drops once when %s is ruined, leaving no record through a save', async (_, ruined) => {
    const f = fixture();
    const { cable } = f.lay(generator, shedLamp);
    const other = f.piece(ruined === generator ? shedLamp : generator);
    f.ruin(f.piece(ruined));
    expect(places(f, cable.uid)).toBe(1);
    expect(f.session.inventory.locate(cable)?.kind).toBe('pile');
    expect(socketsFree(f, other)).toBe(true);
    expect(places(await roundTrip(f), cable.uid)).toBe(1);
  });

  it('brings a coil down to the floor from a socket above it', () => {
    const { upper, placements } = stackedOn(shedLamp);
    const f = fixture(undefined, undefined, placements);
    const { cable } = f.lay(upper, generator, SHORT_CABLE);
    f.move(generator, [2, 1, 3]);
    f.session.sim.scheduler.advance(1);
    const location = f.session.inventory.locate(cable);
    expect(location?.kind === 'pile' && location.pile.pos[1]).toBe(shedLamp.pos[1]);
    expect(f.piece(upper).cables).toBeUndefined();
    expect(places(f, cable.uid)).toBe(1);
  });

  it('drops a cable once when one ruin takes both its pieces', async () => {
    const { upper, placements } = stackedOn(plantLamp);
    // Fastened, so the ruin of what holds it up destroys it too.
    upper.entitySpec!.fixed = true;
    const f = fixture(undefined, undefined, placements);
    const { cable } = f.lay(plantLamp, upper);
    const above = f.piece(upper);
    f.ruin(f.piece(plantLamp));
    expect(f.session.entities.byUid(above.uid)).toBeUndefined();
    expect(f.session.inventory.locate(cable)?.kind).toBe('pile');
    expect(places(f, cable.uid)).toBe(1);
    expect(places(await roundTrip(f, placements), cable.uid)).toBe(1);
  });

  it('keeps every cable and lead of a piece whose ruin is refused', async () => {
    const { upper, placements } = stackedOn(generator);
    const f = fixture(undefined, undefined, placements);
    const { cable } = f.lay(generator, shedLamp);
    const second = f.holdCable();
    const piece = f.piece(generator);
    arrange(f.plug(piece, 'right', 'socket:1'), 'plug a lead');
    // The piece above falls into the ruined one's cell, and walled in there the drops have nowhere to go.
    wallAround(f, generator.pos);
    f.ruin(piece);
    expect(f.session.entities.byUid(piece.uid)).toBe(piece);
    const held = (world: Fixture) => [
      world.piece(generator).cables?.map(({ item }) => item.uid),
      world.session.entities.leadPiece()?.lead.itemUid,
    ];
    expect(held(f)).toEqual([[cable.uid], second.uid]);
    expect(held(await roundTrip(f, placements))).toEqual([[cable.uid], second.uid]);
    // Only the lack of room refused it.
    wallAround(f, generator.pos, false);
    f.ruin(piece);
    expect(f.session.entities.byUid(piece.uid)).toBeUndefined();
    expect(f.piece(upper)).toBeDefined();
  });

  it.each(['host', 'receiving piece'] as const)(
    'takes the cable with a carried %s a dead character leaves no room for',
    async (carried) => {
      const { placements } = stackedOn(shedLamp);
      const f = fixture(undefined, undefined, placements);
      const host = carried === 'host';
      const { cable } = host ? f.lay(shedLamp, generator) : f.lay(generator, shedLamp);
      const lifted = f.piece(shedLamp);
      // The piece above settles into its place, so it can't go back there.
      arrange(f.session.liftFurniture(lifted.uid), 'lift the piece');
      for (let x = -12; x <= 22; x++) {
        for (let z = -12; z <= 22; z++) {
          f.wall([x, shedLamp.pos[1], z], true);
        }
      }
      f.session.sim.hurt(f.session.sim.body.health, 'fixture');
      f.session.replaceControlledCharacter({ handedness: 'right', spawn: [5, 2, 5], start: fixtureReentry() });
      expect(f.session.entities.byUid(lifted.uid)).toBeUndefined();
      expect(places(f, cable.uid)).toBe(0);
      expect(socketsFree(f, f.piece(generator))).toBe(true);
      const restored = await roundTrip(f, placements);
      expect(socketsFree(restored, restored.piece(generator))).toBe(true);
    },
  );

  it('plans one drop for a cable whose two ends both leave', () => {
    const f = fixture();
    const { cable } = f.lay(generator, shedLamp);
    const { drops } = f.session.entities.planRelease(new Set([f.piece(generator), f.piece(shedLamp)]));
    expect(drops.map(({ item }) => item.uid)).toEqual([cable.uid]);
  });

  it("ends a ruined piece's lead, leaving the coil in hand", async () => {
    const f = fixture();
    const cable = f.holdCable();
    arrange(f.plug(f.piece(shedLamp)), 'plug');
    f.ruin(f.piece(shedLamp));
    expect(f.session.entities.leadPiece()).toBeUndefined();
    expect(f.session.inventory.hands.right).toBe(cable);
    expect((await roundTrip(f)).session.entities.leadPiece()).toBeUndefined();
  });

  it("frees the socket a dead character's lead was in", async () => {
    const f = fixture();
    f.holdCable();
    const piece = f.piece(generator);
    arrange(f.plug(piece), 'plug');
    f.session.sim.hurt(f.session.sim.body.health, 'fixture');
    f.session.replaceControlledCharacter({ handedness: 'right', spawn: [5, 1, 5], start: fixtureReentry() });
    expect(f.session.entities.leadPiece()).toBeUndefined();
    expect(socketsFree(f, piece)).toBe(true);
    expect((await roundTrip(f)).session.entities.leadPiece()).toBeUndefined();
  });
});

describe('a replacement character', () => {
  it('plugs, unplugs and pairs on their own handling queue', () => {
    const f = fixture(undefined, undefined, withBox);
    f.session.sim.hurt(f.session.sim.body.health, 'fixture');
    f.session.replaceControlledCharacter({ handedness: 'right', spawn: [5, 1, 5], start: fixtureReentry() });
    f.holdCable();
    const piece = f.piece(generator);
    expect(f.plug(piece)).toBeUndefined();
    expect(f.session.entities.leadPiece()?.entity).toBe(piece);
    expect(f.unplug(piece, f.session.entities.leadPiece()!.lead.socket)).toBeUndefined();
    expect(f.session.entities.leadPiece()).toBeUndefined();
    const remote = f.holdCable(REMOTE, 'left');
    const box = f.piece(authoredBox);
    expect(f.session.cables.pressRemote('left', remote, box)).toBeUndefined();
    f.finish();
    expect(box.pairedRemote).toBe(remote.uid);
  });
});

describe('a switch box and a remote', () => {
  /** A fixture with the box authored in, and the remote of `type` held. */
  const holding = (type = REMOTE, start?: ReturnType<typeof builderOf>) => {
    const f = fixture(undefined, start, withBox);
    const remote = f.holdCable(type);
    const box = f.piece(authoredBox);
    const press = (aimed?: BlockEntity) => {
      arrange(f.session.cables.pressRemote('right', remote, aimed), 'press the remote');
      f.finish();
    };
    const on = (switchBox = box) => f.power.control(switchBox)!.enabled;
    return { f, remote, box, press, on };
  };

  it('pairs on a held press at the box, unties on the same press, and leaves both on an early release', () => {
    const { f, remote, box, press } = holding();
    arrange(f.session.cables.pressRemote('right', remote, box), 'press');
    f.session.cables.releaseUnheld(() => false);
    f.finish();
    expect(box.pairedRemote).toBeUndefined();
    press(box);
    expect(box.pairedRemote).toBe(remote.uid);
    press(box);
    expect(box.pairedRemote).toBeUndefined();
  });

  it('pairs nothing when the player leaves reach before the job ends', () => {
    const { f, remote, box } = holding(SLOW_REMOTE);
    arrange(f.session.cables.pressRemote('right', remote, box), 'press');
    f.walkHome(box, 5);
    expect(f.session.inventory.canReachEntity(box)).toBe(false);
    f.session.sim.scheduler.advance(JOB_SECONDS * 200);
    expect(box.pairedRemote).toBeUndefined();
  });

  it('flips only its paired box, and only within range', () => {
    const near = holding();
    const unpaired = near.on();
    near.press();
    expect(near.on()).toBe(unpaired);
    near.press(near.box);
    near.press();
    expect(near.on()).toBe(!unpaired);
    const far = holding(SHORT_REMOTE);
    far.press(far.box);
    expect(far.box.pairedRemote).toBe(far.remote.uid);
    const before = far.on();
    far.press();
    expect(far.on()).toBe(before);
  });

  it('moves its pairing to the next box it is paired with', () => {
    const { f, remote, box, press, on } = holding(REMOTE, builderOf([SWITCH_BOX_BUILD], 1));
    press(box);
    f.session.inventory.move(remote, { kind: 'pile', pos: [5, 1, 5] });
    const second = f.build([5, 1, 6], SWITCH_BOX_BUILD);
    f.session.inventory.move(remote, { kind: 'hand', side: 'right' });
    press(second);
    const [first, next] = [on(box), on(second)];
    press();
    expect([on(box), on(second)]).toEqual([first, !next]);
    expect(box.pairedRemote).toBeUndefined();
  });
});

describe('a saved cable', () => {
  /** A snapshot holding a laid cable, a lead and a pairing. */
  const cabled = () => {
    const f = fixture(undefined, undefined, withBox);
    const remote = f.holdCable(REMOTE, 'left');
    arrange(f.session.cables.pressRemote('left', remote, f.piece(authoredBox)), 'pair');
    f.finish();
    f.lay(generator, shedLamp);
    f.holdCable();
    arrange(f.plug(f.piece(generator), 'right', 'socket:1'), 'plug a lead');
    return { f, remote };
  };
  type Writable<T> = T extends object ? { -readonly [K in keyof T]: Writable<T[K]> } : T;
  type Snapshot = Writable<SaveSnapshot>;
  type Saved = Snapshot['character']['inventory']['entities']['entities'][number];
  const find = (snapshot: Snapshot, key: 'cables' | 'lead' | 'pairedRemote') =>
    snapshot.character.inventory.entities.entities.find((entity) => entity[key] !== undefined)!;
  const unpowered = (snapshot: Snapshot, without: Saved[]) =>
    snapshot.character.inventory.entities.entities.find(
      (entity) => !without.includes(entity) && entity.type === plantLamp.type,
    )!;

  it('restores both ends, the lead and the pairing', async () => {
    const { f, remote } = cabled();
    const { socket } = f.session.entities.leadPiece()!.lead;
    const restored = await roundTrip(f, withBox);
    expect(restored.piece(authoredBox).pairedRemote).toBe(remote.uid);
    expect(restored.session.entities.leadPiece()).toMatchObject({ lead: { socket } });
    expect(restored.piece(generator).cables?.[0]?.to?.piece).toBe(restored.piece(shedLamp).uid);
  });

  /** A second switch box beside the paired one, as a copy of its record. */
  const addBox = (s: Snapshot): Saved => {
    const box = find(s, 'pairedRemote');
    const beside = [4, 1, 3] as typeof box.pos;
    const copy = { ...box, uid: s.character.inventory.entities.nextUid, origin: beside, pos: beside };
    s.character.inventory.entities.entities.push(copy);
    s.character.inventory.entities.nextUid += 1;
    return copy;
  };

  it('keeps a pairing whose remote is gone, beside an unpaired box', () => {
    const snapshot = structuredClone(cabled().f.snapshot()) as unknown as Snapshot;
    Reflect.deleteProperty(addBox(snapshot), 'pairedRemote');
    const gone = snapshot.character.inventory.nextItemUid;
    snapshot.character.inventory.nextItemUid += 1;
    find(snapshot, 'pairedRemote').pairedRemote = gone;
    const restored = fixture(snapshot as unknown as SaveSnapshot, undefined, withBox);
    expect(restored.piece(authoredBox).pairedRemote).toBe(gone);
  });

  it.each<[string, (snapshot: Snapshot) => void]>([
    [
      'two claims on one socket',
      (s) => {
        find(s, 'lead').lead!.socket = find(s, 'cables').cables![0]!.socket;
      },
    ],
    [
      'a lead whose coil is in no hand',
      (s) => {
        find(s, 'lead').lead!.itemUid = find(s, 'cables').cables![0]!.item.uid;
      },
    ],
    [
      'a laid cable whose far piece is missing',
      (s) => {
        find(s, 'cables').cables![0]!.to!.piece = s.character.inventory.entities.nextUid + 1;
      },
    ],
    [
      'a lead on a carried piece',
      (s) => {
        find(s, 'lead').carried = true;
      },
    ],
    [
      'a waiting coil on a socket its host lacks',
      (s) => {
        const [coil] = find(s, 'cables').cables!;
        Reflect.deleteProperty(coil!, 'to');
        coil!.socket = 9;
      },
    ],
    [
      'a waiting coil that is no cable',
      (s) => {
        const [coil] = find(s, 'cables').cables!;
        Reflect.deleteProperty(coil!, 'to');
        coil!.item.type = REMOTE;
      },
    ],
    [
      'a cable from a piece to itself',
      (s) => {
        const host = find(s, 'cables');
        host.cables![0]!.to = { piece: host.uid, socket: host.cables![0]!.socket === 0 ? 1 : 0 };
      },
    ],
    [
      'one remote paired twice',
      (s) => {
        addBox(s);
      },
    ],
    [
      'a pairing on a piece that is no switch box',
      (s) => {
        const box = find(s, 'pairedRemote');
        Object.assign(unpowered(s, [box]), { pairedRemote: box.pairedRemote });
        Reflect.deleteProperty(box, 'pairedRemote');
      },
    ],
    [
      'a pairing to an item that is no remote',
      (s) => {
        find(s, 'pairedRemote').pairedRemote = find(s, 'lead').lead!.itemUid;
      },
    ],
    [
      'a pairing to a uid not yet issued',
      (s) => {
        find(s, 'pairedRemote').pairedRemote = s.character.inventory.nextItemUid + 1;
      },
    ],
  ])('refuses %s', (_, corrupt) => {
    const snapshot = structuredClone(cabled().f.snapshot()) as unknown as Snapshot;
    corrupt(snapshot);
    expect(() => fixture(snapshot as unknown as SaveSnapshot, undefined, withBox)).toThrow();
  });
});
