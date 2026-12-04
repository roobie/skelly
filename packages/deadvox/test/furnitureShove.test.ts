import type { Registry } from '@skelly/engine/content';
import type { Blow } from '@skelly/engine/internal/core/blow.ts';
import { type FurnitureMover, shoveFurniture } from '@skelly/engine/internal/core/furnitureMove.ts';
import { Inventory } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import type { SoundEmission } from '@skelly/engine/sound';
import { makeScale, type Vec3, World } from '@skelly/engine/world';
import { FurnitureMeshes } from '@skelly/presentation/internal/render/furniture.ts';
import { contentLookup } from '@skelly/presentation/ui';
import { LineSegments } from 'three';
import { describe, expect, it } from 'vitest';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { bashStrikeFixture } from './fixtures/bodyStrike.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import { FISTS_MELEE } from './fixtures/unarmed.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

// A power of two, so a blow of exactly the piece's mass times it reads at the gate, not a rounding either side.
const MINIMUM_SPEED = 0.5;
const MASS_KG = 16;
const AT_GATE = MASS_KG * MINIMUM_SPEED;
const SIZE: Vec3 = [2, 4, 1];
/** A doorway in a wall along z = 0, which the piece fills; a striker south of it shoves it north, to z = -1. */
const DOORWAY: Vec3 = [4, 1, 0];
const SHOVED: Vec3 = [4, 1, -1];
const piece = (id: string, minimumStrength: number) => ({
  id,
  name: 'Fixture barricade',
  size: SIZE,
  color: '#777777',
  material: 'wood',
  massKg: MASS_KG,
  breach: { minimumStrength, durability: 1e6 },
  container: { pockets: [{ grid: [10, 10], handlingSimSeconds: 1 }] },
});
const built = buildFixtureRegistry([
  ...baseContentSources(),
  {
    source: 'shove-fixture',
    data: {
      furniture: [
        // A blow at the gate marks one and leaves the other untouched, so damage and shove read apart.
        piece('shove_soft', AT_GATE / 8),
        piece('shove_braced', AT_GATE * 8),
      ],
    },
  },
]);
if (built.issues.length > 0) {
  throw new Error(JSON.stringify(built.issues));
}
const tuning = built.registry.inventory.get(fixtureIds.player)!;
const SHAMBLER = built.registry.actors.get('shambler')!;
/**
 * The base content with the fixture's own shove minimum and a shambler bashing at `impulse`, registered in place of
 * the base one so a restored save finds the same bash.
 */
const content = (impulse: number) => {
  const bash = bashStrikeFixture(built.registry, { impulse });
  const bashing = bash.bashing(SHAMBLER);
  const registry: Registry = {
    ...built.registry,
    meleeClasses: new Map(bash.meleeClasses),
    damageKinds: new Map(bash.damageKinds),
    actors: new Map(built.registry.actors).set(bashing.id, bashing),
    inventory: new Map(built.registry.inventory).set(fixtureIds.player, {
      ...tuning,
      furnitureMove: { ...tuning.furnitureMove, shove: { minimumSpeedMetresPerSimSecond: MINIMUM_SPEED } },
    }),
  };
  return { registry, bashing };
};
const { registry } = content(0);
const blow = (strength: number): Blow => ({ strength, kind: 'blunt' });
const BLOW_SOUNDS = new Set<string>(Object.values(registry.furnitureMaterials.get('wood')!.blowSounds));

describe('the shove gate', () => {
  const striker = { pos: [5, 1, 3] as Vec3 };
  const unit = ({ type = 'shove_soft', fixed = false } = {}) => {
    const inventory = new Inventory(registry);
    const entity = inventory.furnish({ type, pos: DOORWAY, size: SIZE, facing: 'n', ...(fixed ? { fixed } : {}) })!;
    const mover: FurnitureMover = {
      inventory,
      player: { ...striker, vel: [0, 0, 0], halfWidth: 0.4, height: 3.6, onGround: true },
      blockSize: 0.5,
      others: [],
      stamina: 100,
      terrainSolid: (_x, y) => y === 0,
    };
    return { inventory, entity, mover };
  };

  it.each([
    { at: 'below', factor: 0.99, shoves: false },
    { at: 'at', factor: 1, shoves: true },
    { at: 'above', factor: 2, shoves: true },
  ])('admits a blow whose impulse over the mass is $at the minimum speed: $shoves', ({ factor, shoves }) => {
    const { inventory, entity, mover } = unit();
    const mark = inventory.entities.standing;
    expect(shoveFurniture(mover, entity, blow(AT_GATE * factor), striker)).toBe(shoves);
    expect(entity.pos).toEqual(shoves ? SHOVED : DOORWAY);
    // Waiting actors, lamp reach and drawn bounds learn of a moved piece only through this journal.
    expect(inventory.entities.standingChangesSince(mark)).toEqual(shoves ? [entity] : []);
  });

  it('moves the focus outline of a shoved piece to where it now stands', () => {
    const { inventory, entity, mover } = unit();
    const definition = registry.furniture.get(entity.type)!;
    const outline = (meshes: FurnitureMeshes) => {
      // Every sync keeps the marker as the group's last child.
      const marker = meshes.group.children.at(-1);
      expect(marker).toBeInstanceOf(LineSegments);
      return { visible: marker!.visible, position: marker!.position.toArray(), scale: marker!.scale.toArray() };
    };
    const focused = new FurnitureMeshes(mover.blockSize);
    focused.sync(inventory.entities);
    focused.mark(entity, definition);
    const before = outline(focused);
    expect(before.visible).toBe(true);
    expect(shoveFurniture(mover, entity, blow(AT_GATE * 2), striker)).toBe(true);
    focused.sync(inventory.entities);
    // The play loop marks the same target every frame, which must not hold the outline at the old place.
    focused.mark(entity, definition);
    const fresh = new FurnitureMeshes(mover.blockSize);
    fresh.sync(inventory.entities);
    fresh.mark(entity, definition);
    expect(outline(fresh)).not.toEqual(before);
    expect(outline(focused)).toEqual(outline(fresh));
    focused.dispose();
    fresh.dispose();
  });

  it('lets what a piece holds only raise the blow its shove needs', () => {
    const loaded = unit();
    expect(
      loaded.inventory.add(loaded.inventory.create('canned_beans'), {
        kind: 'furniture',
        entity: loaded.entity,
        pocket: 0,
      }),
    ).toBe(true);
    expect(loaded.inventory.entities.massKg(loaded.entity)).toBeGreaterThan(MASS_KG);
    for (const factor of [0.99, 1]) {
      expect(shoveFurniture(loaded.mover, loaded.entity, blow(AT_GATE * factor), striker)).toBe(false);
    }
    expect(loaded.entity.pos).toEqual(DOORWAY);
  });

  it.each(['fixed', 'door'] as const)('never shoves a %s piece, however hard the blow', (kind) => {
    const setup = unit({ fixed: kind === 'fixed' });
    const { inventory, mover } = setup;
    let { entity } = setup;
    if (kind === 'door') {
      const door = [...registry.furniture.values()].find((def) => def.door !== undefined)!;
      const doors = { ...registry, furniture: new Map(registry.furniture).set(door.id, { ...door, massKg: MASS_KG }) };
      const doorInventory = new Inventory(doors);
      entity = doorInventory.furnish({ type: door.id, pos: [10, 1, 10], size: door.size, facing: 'n' })!;
      const from = [...entity.pos];
      expect(
        shoveFurniture({ ...mover, inventory: doorInventory }, entity, blow(AT_GATE * 100), { pos: [11, 1, 13] }),
      ).toBe(false);
      expect(entity.pos).toEqual(from);
      return;
    }
    const mark = inventory.entities.standing;
    expect(shoveFurniture(mover, entity, blow(AT_GATE * 100), striker)).toBe(false);
    expect(entity.pos).toEqual(DOORWAY);
    expect(inventory.entities.standingChangesSince(mark)).toEqual([]);
  });

  it.each(['body', 'wall', 'partial'] as const)(
    'refuses past a %s without moving or publishing anything',
    (obstacle) => {
      const { inventory, entity, mover } = unit();
      const blocked: FurnitureMover = {
        ...mover,
        ...(obstacle === 'body' ? { others: [{ ...mover.player, pos: [5, 1, -0.5] as Vec3 }] } : {}),
        ...(obstacle === 'wall'
          ? { terrainSolid: (x: number, y: number, z: number) => y === 0 || (x === 4 && y === 1 && z === -1) }
          : {}),
        ...(obstacle === 'partial'
          ? { terrainSolid: (x: number, y: number, z: number) => y === 0 && (z >= 0 || x === 4) }
          : {}),
      };
      const mark = inventory.entities.standing;
      expect(shoveFurniture(blocked, entity, blow(AT_GATE * 2), striker)).toBe(false);
      expect(entity.pos).toEqual(DOORWAY);
      expect(inventory.entities.standingChangesSince(mark)).toEqual([]);
    },
  );

  it.each([
    {
      landing: 'a lower floor',
      terrainSolid: (_x: number, y: number, z: number) => (z >= 0 ? y === 0 : y === -1),
      lands: true,
    },
    { landing: 'nothing', terrainSolid: (_x: number, y: number, z: number) => y === 0 && z >= 0, lands: false },
  ])('keeps a piece and what it holds whole when its shove off an edge finds $landing', ({ terrainSolid, lands }) => {
    const { inventory, entity, mover } = unit();
    const held = inventory.create('canned_beans');
    expect(inventory.add(held, { kind: 'furniture', entity, pocket: 0 })).toBe(true);
    expect(shoveFurniture({ ...mover, terrainSolid }, entity, blow(AT_GATE * 2), striker)).toBe(lands);
    expect(inventory.entities.byUid(entity.uid)).toBe(entity);
    expect(entity.pos).toEqual(lands ? [4, 0, -1] : DOORWAY);
    expect(inventory.locate(held)).toMatchObject({ kind: 'furniture', entity });
  });
});

/** A room south of z = 0 whose one way out is the doorway the fixture piece fills, opening on a floored yard. */
const buildYard = (world: World, stone: number): void => {
  for (let x = -4; x < 14; x++) {
    for (let z = -12; z < 12; z++) {
      world.setBlock(x, 0, z, stone);
      const doorwayWall = z === 0 && (x < DOORWAY[0] || x >= DOORWAY[0] + SIZE[0]);
      const roomWall = z >= 0 && z <= 8 && (x === -1 || x === 10 || z === 8) && x >= -1 && x <= 10;
      for (let y = 1; y <= 6 && (doorwayWall || roomWall); y++) {
        world.setBlock(x, y, z, stone);
      }
    }
  }
};

const runtime = (
  { registry: worldContent }: { registry: Registry } = { registry },
  {
    spawn = [5, 1, -6] as Vec3,
    restore,
    type = 'shove_soft',
  }: { spawn?: Vec3; restore?: SaveSnapshot; type?: string } = {},
) => {
  const world = new World();
  // A save holds the columns this builds, so a restored run starts from an empty world.
  if (!restore) {
    buildYard(world, worldContent.blockIds.get('stone')!);
  }
  const played: Readonly<SoundEmission>[] = [];
  const { entities } = new Inventory(worldContent);
  // The game's solidity query holds standing pieces as well as terrain, so a piece stands in an actor's way.
  const solid = (x: number, y: number, z: number): boolean =>
    worldContent.blocks[world.getBlock(x, y, z)]?.solid === true || entities.isSolid(x, y, z);
  const session = createSession({
    registry: worldContent,
    entities,
    actorFigureFiles: stackActorFigureFiles(worldContent),
    world,
    isSolid: solid,
    isOpaque: () => false,
    scale: makeScale(0.5),
    seed: 11,
    start: 43_200,
    spawn,
    ready: () => true,
    ...(restore ? { restore } : {}),
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: (sound) => played.push(sound) },
    notice: () => undefined,
    onRead: () => undefined,
  });
  const entity = restore ? undefined : session.inventory.entities.add({ type, pos: DOORWAY, size: SIZE, facing: 'n' })!;
  const blows = () => played.filter(({ event }) => BLOW_SOUNDS.has(event)).length;
  /** Frames until `until` holds, at most `seconds`; whether it came to hold. */
  const advanceUntil = (seconds: number, until: () => boolean): boolean => {
    session.sim.paused = false;
    for (let frame = 0; frame < seconds * 60; frame++) {
      if (until()) {
        return true;
      }
      session.frame(1 / 60);
    }
    return until();
  };
  return { session, entity, blows, advanceUntil };
};

/** The player's fists swing north at the piece in the doorway, with the swing's impulse set to `strength`. */
const playerStrikes = (strength: number, type: string, wall = false) => {
  const run = runtime({ registry }, { spawn: [5, 1, 2], type });
  if (wall) {
    run.session.inventory.entities.add({ type: 'shove_braced', pos: SHOVED, size: SIZE, facing: 'n' });
  }
  const hands = { right: null, left: null };
  run.session.playerCombat.beginMeleeSwing({
    origin: run.session.chest(),
    direction: [0, 0, -1],
    weapon: { ...FISTS_MELEE, impulse: strength },
    profile: 'fists',
    twoHanded: false,
    hands,
  });
  run.session.playerCombat.tick(run.session.playerCombat.activeMeleeAction!.contactAt, hands);
  return run;
};

/** An actor south of the doorway chases the player north of it, bashing with an impulse of `strength`. */
const actorChases = (strength: number, type = 'shove_soft') => {
  const fixture = content(strength);
  const run = runtime(fixture, { type });
  const id = run.session.actors.add(fixture.bashing, [5, 1, 5], [0, 0, -1]);
  return { ...run, fixture, actor: () => run.session.actorStore.get(id)! };
};

describe('a blow shoves', () => {
  it.each([
    { striker: 'player', at: 'below', factor: 0.99, shoves: false },
    { striker: 'player', at: 'at', factor: 1, shoves: true },
    { striker: 'actor', at: 'below', factor: 0.99, shoves: false },
    { striker: 'actor', at: 'at', factor: 1, shoves: true },
  ])('passes the same gate for the $striker with a blow $at it: $shoves', ({ striker, factor, shoves }) => {
    const strength = AT_GATE * factor;
    const { entity, blows, advanceUntil } =
      striker === 'player' ? playerStrikes(strength, 'shove_braced') : actorChases(strength, 'shove_braced');
    // The player's swing has landed by now; the actor first walks up to the piece.
    expect(advanceUntil(30, () => blows() > 0)).toBe(true);
    expect(entity!.pos).toEqual(shoves ? SHOVED : DOORWAY);
    // Too weak to mark the braced piece either way: the shove reads the blow apart from its damage.
    expect(entity!.damage).toBeUndefined();
  });

  it('does a blow its full damage whether it shoves the piece or a piece behind braces it', () => {
    const shoved = playerStrikes(AT_GATE, 'shove_soft');
    const braced = playerStrikes(AT_GATE, 'shove_soft', true);
    expect([shoved.entity!.pos, braced.entity!.pos]).toEqual([SHOVED, DOORWAY]);
    expect(shoved.entity!.damage).toBeGreaterThan(0);
    expect(shoved.entity!.damage).toBe(braced.entity!.damage);
  });

  it('lets a shove take the bash its cadence allows, and the actor push on through by its ordinary pursuit', () => {
    const { entity, actor, advanceUntil, fixture } = actorChases(AT_GATE * 2);
    const agent = fixture.bashing.agent!;
    const cadence = Math.max(
      fixture.bashing.attack!.cooldownSimSeconds,
      agent.obstacleBashIntervalSimSeconds.chase ?? 0,
    );
    const shoves: number[] = [];
    let frame = 0;
    let [, , last] = entity!.pos;
    const through = advanceUntil(60, () => {
      frame += 1;
      if (entity!.pos[2] !== last) {
        shoves.push(frame / 60);
        [, , last] = entity!.pos;
      }
      return actor().body.pos[2] < DOORWAY[2] - 1;
    });
    expect(shoves.length).toBeGreaterThan(1);
    for (let index = 1; index < shoves.length; index++) {
      expect(shoves[index]! - shoves[index - 1]!).toBeGreaterThanOrEqual(cadence - 1 / 60);
    }
    expect(through).toBe(true);
  });

  it('never shoves a piece a grenade blast strikes and leaves standing, though a blow as strong would', () => {
    const run = runtime({ registry }, { spawn: [5, 1, 8] });
    const grenade = run.session.inventory.create('frag_grenade');
    run.session.fuses.togglePin(grenade);
    expect(run.session.inventory.add(grenade, { kind: 'pile', pos: [5, 1, 2] })).toBe(true);
    const { blast, fuseSimSeconds } = registry.items.get('frag_grenade')!.explosive!;
    expect(blast.materialStrength / MASS_KG).toBeGreaterThan(MINIMUM_SPEED);
    run.session.sim.scheduler.advance(fuseSimSeconds + 1);
    expect(run.session.inventory.itemByUid(grenade.uid)).toBeUndefined();
    expect(run.session.entities.byUid(run.entity!.uid)).toBe(run.entity);
    // The blast's damage shows it reached the piece, so the unmoved piece is the blast declining to shove.
    expect(run.entity!.damage).toBeGreaterThan(0);
    expect(run.entity!.pos).toEqual(DOORWAY);
  });

  it('continues a save of a shoved, loaded, damaged piece and the actor pursuing past it', async () => {
    const fixture = content(AT_GATE * 2);
    const { session, entity, advanceUntil } = runtime(fixture);
    const held = session.inventory.create('canned_beans');
    expect(session.inventory.add(held, { kind: 'furniture', entity: entity!, pocket: 0 })).toBe(true);
    const id = session.actors.add(fixture.bashing, [5, 1, 5], [0, 0, -1]);
    expect(advanceUntil(30, () => entity!.pos[2] < DOORWAY[2])).toBe(true);
    const saved = { pos: [...entity!.pos], damage: entity!.damage };
    expect(saved.damage).toBeGreaterThan(0);
    const snapshot = session.snapshot({ worldId: 'shove-world', characterId: 'shove-character' });
    const decoded = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(fixture.registry, ...query),
    });
    const loaded = runtime(fixture, { restore: decoded.snapshot });
    const restored = loaded.session.entities.byUid(entity!.uid)!;
    expect({ pos: restored.pos, damage: restored.damage }).toEqual(saved);
    expect(loaded.session.inventory.locate(loaded.session.inventory.itemByUid(held.uid)!)).toMatchObject({
      kind: 'furniture',
      entity: restored,
    });
    const actor = () => loaded.session.actorStore.get(id)!;
    expect(loaded.advanceUntil(60, () => actor().body.pos[2] < DOORWAY[2] - 1)).toBe(true);
  });
});
