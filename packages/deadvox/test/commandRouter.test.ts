import {
  InputReplayPlayer,
  InputReplayRecorder,
  PlayerControls,
  RELOAD_GESTURE_MS,
  type ReplayControlSample,
  type ReplayInputData,
} from '@skelly/engine/input';
import { actionText } from '@skelly/engine/internal/core/actionText.ts';
import { Compression, longActionLimits } from '@skelly/engine/internal/core/compression.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { INVENTORY_TAB_BINDINGS } from '@skelly/engine/internal/core/inputActions.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import type { CommandRouterPorts } from '@skelly/engine/internal/game/commandRouter.ts';
import { registerDoorAction } from '@skelly/engine/internal/game/doorAction.ts';
import { FirearmMechanics, type FirearmShotInput } from '@skelly/engine/internal/game/firearmHandling.ts';
import { planRealFrame } from '@skelly/engine/internal/game/frameDriver.ts';
import { replayStateFingerprint } from '@skelly/engine/internal/game/inputReplay.ts';
import { registerWindowAction } from '@skelly/engine/internal/game/windowAction.ts';
import {
  firearmHandlingFor,
  HandlingQueue,
  Inventory,
  type ItemAction,
  PILE_GRID,
  repairCeiling,
} from '@skelly/engine/inventory';
import type { SaveSnapshot } from '@skelly/engine/save';
import { createCommandRouter, createSession, type Session } from '@skelly/engine/session';
import { Character, dominantSide, offSide, PlayerTickActions, realSeconds, type Simulation } from '@skelly/engine/sim';
import { copyVehicleWorkPlacement } from '@skelly/engine/vehicles';
import {
  BlockEntities,
  boardableDoor,
  boardingFits,
  FILLER_PART,
  fillerBoxes,
  makeScale,
  type Vec3,
  World,
} from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry, baseRegistryWith } from './baseRegistry.ts';
import { routerPorts, unused } from './commandRouterPorts.ts';
import { fixtureSources } from './economyFixtures.ts';
import { FIXTURE_WAND, fixtureMagicGrants, fixtureMagicSource } from './fixtures/magic.ts';
import {
  DIESEL_CAN,
  GENERATOR,
  parkAtFiller,
  pourFixture,
  placements as pourPlacements,
  volumeOf,
} from './pourFixture.ts';
import {
  arrange,
  authoredBox,
  base,
  blockSize as CABLE_BLOCK_SIZE,
  fixture as cableFixture,
  registry as cableRegistry,
  devices,
  JOB_SECONDS,
  REMOTE,
  shedLamp,
} from './powerCableFixture.ts';
import { COMPRESSION_CAPS_FIXTURE, Simulation as SimulationFixture } from './simulationFixture.ts';
import { blockId, createRuntime } from './snapshotTestSupport.ts';

const registry = baseRegistry();

const automaticRifleInHand = () => {
  const inventory = new Inventory(registry);
  for (const def of registry.items.values()) {
    const action = def.model ? registry.models.get(def.model)?.gun?.action : undefined;
    if (!action || action.triggerMode === 'semi') {
      continue;
    }
    const item = inventory.create(def.id);
    const data = firearmHandlingFor(item, registry);
    if (data.action.fire && data.roundsPerSimSecond !== undefined && !item.firearm?.cylinder) {
      if (!inventory.add(item, { kind: 'hand', side: dominantSide(inventory.character) })) {
        throw new Error(`${def.id} does not fit the dominant hand`);
      }
      return { inventory, item, roundsPerSimSecond: data.roundsPerSimSecond };
    }
  }
  throw new Error('No authored automatic firearm');
};

describe('command router at an interruption prompt', () => {
  /** A wait stopped by an emitted interruption, its prompt waiting, and a router over a closed inventory. */
  const interrupted = () => {
    const sim = new SimulationFixture({ seed: 1 });
    const refusal = sim.actions.startWait();
    sim.emit({ kind: 'interrupt', reason: 'test interruption' });
    sim.frame(1);
    if (refusal !== undefined || !sim.compression.waitsOnPrompt) {
      throw new Error(`The wait did not reach a waiting prompt: ${refusal ?? 'no interruption'}`);
    }
    const session = { sim, rest: { action: undefined } } as unknown as Session;
    const inventory: { open: boolean; tab?: string } = { open: false };
    const ports = routerPorts({ session: () => session });
    const router = createCommandRouter({
      ...ports,
      presentation: {
        ...ports.presentation,
        openInventory: (tab) => {
          inventory.open = true;
          inventory.tab = tab;
        },
        modal: {
          ...ports.presentation.modal,
          readingOpen: () => false,
          mainMenuOpen: () => false,
          screenOpen: () => inventory.open,
          toggleInventory: () => {
            inventory.open = !inventory.open;
          },
        },
      },
    });
    return { sim, router, inventory };
  };

  it('opens and closes the inventory over the prompt, which waits on until Stop ends the action', () => {
    const { sim, router, inventory } = interrupted();
    router.modalCommand('ui.inventory-toggle');
    expect(inventory.open).toBe(true);
    expect(sim.compression.refusesKeys).toBe(true);
    router.modalCommand('ui.inventory-toggle');
    expect(inventory.open).toBe(false);
    expect(sim.compression.interruption).toBe('test interruption');

    expect(router.modalCommand('handling.stop')).toBe(true);
    expect(sim.actions.job).toBeUndefined();
    expect(sim.compression.interruption).toBeUndefined();
  });

  it('opens the inventory at a tab from the prompt, as the inventory key does', () => {
    const { sim, router, inventory } = interrupted();
    const [{ action, tab }] = INVENTORY_TAB_BINDINGS;
    expect(router.modalCommand(action)).toBe(true);
    expect(inventory).toEqual({ open: true, tab });
    expect(sim.compression.interruption).toBe('test interruption');
  });
});

describe('command router job commands', () => {
  it.each([
    { operation: 'continue' as const, closes: 1 },
    { operation: 'apart' as const, closes: 0 },
  ])('closes the inventory screen $closes times for $operation on a job a vehicle holds', ({ operation, closes }) => {
    const runtime = createRuntime();
    const { inventory, session } = runtime;
    for (const held of [inventory.hands.left, inventory.hands.right]) {
      if (held) {
        expect(inventory.move(held, { kind: 'pile', pos: inventory.dropFeet()! }).ok).toBe(true);
      }
    }
    for (const type of ['wrench', 'scissor_jack']) {
      expect(inventory.add(inventory.create(type), { kind: 'pile', pos: inventory.dropFeet()! })).toBe(true);
    }
    // The player spawns in the air here: the wheel needs ground to land on.
    const [fx, fy, fz] = inventory.dropFeet()!;
    for (const dx of [-1, 0, 1]) {
      for (const dz of [-1, 0, 1]) {
        runtime.world.setBlock(fx + dx, fy - 1, fz + dz, blockId('planks'));
      }
    }
    const [x, y, z] = runtime.player.body.pos;
    const vehicleId = inventory.registerVehicle({
      blueprint: 'hatchback',
      placementKey: 'router.wheel',
      // Not over the player's feet, where the wheel would land.
      origin: [x + 6, y, z + 3],
      facing: 'n',
    });
    const wheel = inventory.vehicles.get(vehicleId)!.sites.find(({ id }) => id === 'front_wheel_near')!;
    expect(
      session.crafting.servicePart({
        target: { kind: 'vehicle', vehicleId, site: { id: wheel.id, ...copyVehicleWorkPlacement(wheel) } },
        operation: 'remove',
      }),
    ).toBeUndefined();
    runtime.sim.actions.stop();
    const itemUid = inventory.vehicles.get(vehicleId)!.work!.uid;

    let closed = 0;
    const router = createCommandRouter(
      routerPorts({
        session: () => session,
        inventory: () => inventory,
        sim: () => runtime.sim,
        presentation: {
          ...routerPorts({}).presentation,
          closeInventoryScreen: () => {
            closed += 1;
          },
          syncMenuState: () => undefined,
        },
      }),
    );

    expect(router.applyScreenCommand({ kind: 'inventory.work', itemUid, operation })).toBeUndefined();
    expect(closed).toBe(closes);
  });
});

describe('command router furniture choices', () => {
  it('offers Repair on a repairable piece, as the action ring does', () => {
    const furniture = 'router_repair_furniture';
    const repairRegistry = baseRegistryWith(
      fixtureSources([
        {
          source: 'router-repair-fixture',
          data: {
            items: [
              { id: 'router_repair_stock', name: 'Fixture stock', category: 'material', size: [1, 1], weight: 1 },
            ],
            furniture: [{ id: furniture, name: 'Fixture furniture', size: [1, 1, 1], color: '#777777' }],
            recipes: [
              {
                id: 'router_repair',
                kind: 'repair',
                result: { item: 'router_repair_stock', count: 1 },
                repair: { entity: furniture, skill: 'crafting', amount: 0.2, perSkill: 0 },
                timeGameMinutes: 1,
                skills: {},
                qualities: {},
                components: [[{ item: 'router_repair_stock', count: 1 }]],
              },
            ],
          },
        },
      ]),
    );
    const character = new Character(repairRegistry);
    character.initializeProgression({}, ['router_repair']);
    const inventory = new Inventory(repairRegistry);
    const piece = inventory.entities.add({ type: furniture, pos: [0, 0, 0], size: [1, 1, 1], facing: 'n' })!;
    // Below its repair ceiling, since a piece at it is offered no Repair.
    inventory.entities.wear(piece, 1 - repairCeiling(repairRegistry, repairRegistry.recipes.get('router_repair')) / 2);
    const session = {
      inventory,
      entities: inventory.entities,
      character,
      isObjective: () => false,
      rest: { action: undefined },
      sim: { time: 0, compression: { admitKey: () => true } },
    } as unknown as Session;
    const offered: string[][] = [];
    const ports = routerPorts({
      registry: repairRegistry,
      session: () => session,
      inventory: () => inventory,
      sim: () => session.sim,
    });
    ports.presentation.openFurnitureChoices = (_entity, actions) => {
      offered.push(actions.map(({ id }) => id));
    };
    const router = createCommandRouter(ports);
    router.applyScreenCommand({ kind: 'furniture.interact', entityUid: piece.uid, alternatives: true });
    expect(offered).toHaveLength(1);
    expect(offered[0]).toContain('repair');
  });

  it('offers the bar lift in the ring of a barred door that a known recipe could also board', () => {
    const doorDef = [...registry.furniture.values()].find((def) => def.door && boardableDoor(def))!;
    const boardingRecipe = [...registry.recipes.values()].find(({ result }) => {
      const boarding = 'boarding' in result ? registry.boardings.get(result.boarding) : undefined;
      return boarding !== undefined && boardingFits(doorDef, boarding);
    })!;
    const bar = [...registry.items.values()].find((def) => def.doorBar)!;
    const character = new Character(registry);
    character.initializeProgression({}, [boardingRecipe.id]);
    const inventory = new Inventory(registry);
    const door = inventory.entities.add({ type: doorDef.id, pos: [0, 0, 0], size: [...doorDef.size], facing: 'n' })!;
    const front: Vec3 = [door.size[0] / 2, 0, -1];
    inventory.actorPosition = () => front;
    inventory.canReachEntity = () => true;
    expect(inventory.entities.setBar(door, front, bar.id)).toBeUndefined();
    const queue = new HandlingQueue(inventory);
    registerDoorAction({
      queue,
      inventory,
      player: unused,
      others: () => [],
      playWorldSound: () => undefined,
      vehicleIn: () => false,
      closeBlockedMessages: { player: 'p', other: 'o', vehicle: 'v' },
    });
    const session = {
      inventory,
      entities: inventory.entities,
      character,
      queue,
      isObjective: () => false,
      rest: { action: undefined },
      sim: { time: 0, compression: { admitKey: () => true } },
    } as unknown as Session;
    const offered: ItemAction[][] = [];
    const ports = routerPorts({ session: () => session, inventory: () => inventory, sim: () => session.sim });
    ports.presentation.openFurnitureChoices = (_entity, actions) => {
      offered.push(actions);
    };
    const router = createCommandRouter(ports);
    router.applyScreenCommand({ kind: 'furniture.interact', entityUid: door.uid, alternatives: true });
    expect(offered[0]?.map(({ id }) => id)).toEqual(expect.arrayContaining(['board_up', 'lift_bar']));

    expect(router.applyScreenCommand({ kind: 'furniture.lift', entityUid: door.uid })).toBeUndefined();
    queue.tick(bar.doorBar!.liftSimSeconds + 1);
    expect(door.bar).toBeUndefined();
    expect(inventory.hands[dominantSide(inventory.character)]?.type).toBe(bar.id);
  });
});

describe('command router window aim', () => {
  const windowDef = [...registry.furniture.values()].find((def) => def.window?.initialPane === 'intact')!;
  const curtainDef = [...registry.boardings.values()].find((def) => def.curtain)!;
  /** A shut, latched window hung with a curtain, worked from its inside face through the real window action. */
  const curtained = (open: boolean) => {
    const inventory = new Inventory(registry);
    const window = inventory.entities.add({
      type: windowDef.id,
      pos: [0, 0, 0],
      size: [...windowDef.size],
      facing: 'n',
      fixed: true,
    })!;
    const inside: Vec3 = [window.size[0] / 2, 1, windowDef.window!.inside === 'back' ? 3 : -2];
    const refusal =
      inventory.entities.board(window, 'back', curtainDef.id) ??
      (open ? inventory.entities.operateWindow(window, 'openCurtain', inside, []) : undefined);
    if (refusal) {
      throw new Error(JSON.stringify(refusal));
    }
    inventory.actorPosition = () => inside;
    inventory.canReachEntity = () => true;
    const queue = new HandlingQueue(inventory);
    registerWindowAction(queue, inventory, () => []);
    const session = {
      inventory,
      entities: inventory.entities,
      queue,
      isObjective: () => false,
      rest: { action: undefined },
      sim: { time: 0, compression: { admitKey: () => true } },
    } as unknown as Session;
    const router = createCommandRouter(
      routerPorts({ session: () => session, inventory: () => inventory, sim: () => session.sim }),
    );
    const press = (payload: { alternatives?: true; part?: 'curtain' }) => {
      router.applyScreenCommand({ kind: 'furniture.interact', entityUid: window.uid, ...payload });
      queue.tick(Math.max(windowDef.window!.handlingSimSeconds, curtainDef.curtain!.handlingSimSeconds) + 1);
    };
    return { entities: inventory.entities, window, press };
  };

  it('toggles the curtain on use aimed at its cloth and leaves the sash shut and latched', () => {
    const { entities, window, press } = curtained(true);
    press({ part: 'curtain' });
    expect(entities.curtainClosed(window)).toBe(true);
    expect(window.window).toMatchObject({ open: false, latched: true });
    press({ part: 'curtain' });
    expect(entities.curtainClosed(window)).toBe(false);
    expect(window.window).toMatchObject({ open: false, latched: true });
  });

  it('works the window on use and hold aimed away from the cloth, leaving a closed curtain closed', () => {
    const { entities, window, press } = curtained(false);
    press({});
    expect(window.window).toMatchObject({ latched: false, open: false });
    press({});
    expect(window.window).toMatchObject({ open: true });
    press({});
    press({ alternatives: true });
    expect(window.window).toMatchObject({ open: false, latched: true });
    expect(entities.curtainClosed(window)).toBe(true);
  });
});

describe('command router', () => {
  it('fires an automatic weapon on the press tick, then at its cadence while the trigger is held', () => {
    const { inventory, roundsPerSimSecond } = automaticRifleInHand();
    // The router reads only the clock and the body's action refusal.
    const sim = { time: 0, body: { actionRefusal: undefined } } as unknown as Pick<Simulation, 'time' | 'body'>;
    // The gun is raised with the pointer in play, and the session holds it ready.
    const controls = new PlayerControls({ playing: () => true, viewerInputAllowed: () => true, held: () => false });
    controls.rightMouseHeld = true;
    const session = {
      sim: { compression: { locksInput: false } },
      firearms: { isReady: () => true },
      castCharge: { active: false },
      cables: { releaseUnheld: () => undefined },
      pours: { releaseUnheld: () => undefined },
    } as unknown as Session;
    const shots: number[] = [];
    const router = createCommandRouter(
      routerPorts({
        controls,
        session: () => session,
        pointerLocked: () => true,
        menuPointer: () => false,
        inventory: () => inventory,
        sim: () => sim,
        firearmShotInput: (_uid, atSimSeconds) => ({ simTime: atSimSeconds }) as FirearmShotInput,
        fire: (shot) => {
          shots.push(shot.simTime);
          return true;
        },
      }),
    );
    const interval = 1 / roundsPerSimSecond;
    router.controls.heldDominantUse!(1, true, true);
    expect(shots).toEqual([1]);
    router.controls.heldDominantUse!(1 + 1.5 * interval, false, true);
    expect(shots).toHaveLength(2);
    expect(shots[1]).toBeCloseTo(1 + interval, 9);
  });

  it('refuses a raised gun whose export carries no action by its fire reason, through every trigger path', () => {
    const def = [...registry.items.values()].find((candidate) => {
      const gun = candidate.firearm && candidate.model ? registry.models.get(candidate.model)?.gun : undefined;
      return gun !== undefined && gun.action === undefined && gun.revolver === undefined;
    });
    if (!def) {
      throw new Error('No base gun without an exported action');
    }
    const inventory = new Inventory(registry);
    const gun = inventory.create(def.id);
    expect(inventory.add(gun, { kind: 'hand', side: dominantSide(inventory.character) })).toBe(true);
    const firearms = new FirearmMechanics(inventory, new HandlingQueue(inventory), {
      blockSize: 1,
      isSolid: () => false,
      pose: () => undefined,
      onEjection: () => undefined,
      onCommittedShot: () => undefined,
    });
    const reason = firearms.fireReason(gun.uid);
    expect(reason).toBeDefined();
    const sim = { time: 0, paused: false, dead: false, body: { actionRefusal: undefined } };
    const controls = new PlayerControls({ playing: () => true, viewerInputAllowed: () => true, held: () => false });
    controls.rightMouseHeld = true;
    const session = {
      sim: { ...sim, compression: { locksInput: false, refusesKeys: false } },
      queue: { busy: false },
      survival: { selectedItemAction: () => undefined },
      sharpening: { wheelMethod: () => undefined },
      castCharge: { active: false },
      cables: { releaseUnheld: () => undefined },
      pours: { releaseUnheld: () => undefined },
      // The gun points at open air, so no grinding wheel takes the press.
      playerEye: () => [0.5, 0.5, 0.5],
      playerLookDirection: () => [0, 0, 1],
      inventory,
      entities: new BlockEntities(registry),
      vehicleParts: { near: () => [], partsOf: () => [] },
      ladderHold: { on: false },
      actorStore: new Map(),
      firearms: { busy: false, isReady: () => true, fireReason: (uid: number) => firearms.fireReason(uid) },
    } as unknown as Session;
    const refusals: unknown[] = [];
    const router = createCommandRouter(
      routerPorts({
        controls,
        session: () => session,
        pointerLocked: () => true,
        menuPointer: () => false,
        inventory: () => inventory,
        sim: () => sim as unknown as Simulation,
        pick: { worldSeed: 0, isSolid: () => false, isOpaque: () => false },
        presentation: { ...routerPorts({}).presentation, refusal: (refused) => refusals.push(refused) },
        firearmShotInput: (_uid, atSimSeconds) => ({ simTime: atSimSeconds }) as FirearmShotInput,
        // The session fires only what its fire reason admits.
        fire: (shot) => firearms.fireReason(gun.uid) === undefined && shot !== undefined,
        fireReason: (uid) => firearms.fireReason(uid),
      }),
    );
    router.controls.heldDominantUse!(1, true, true);
    expect(router.controls.automaticFireHeld!()).toBe(false);
    router.controls.useDominant!();
    expect(refusals).toEqual([reason]);
  });

  it('blocks a melee hit in a replay viewed without pointer lock, as the live run with the guard raised did', () => {
    // Empty hands and a raised guard: the recorded sample says input reached the world.
    const inventory = new Inventory(registry);
    const controls = new PlayerControls({ playing: () => true, viewerInputAllowed: () => true, held: () => false });
    controls.rightMouseHeld = true;
    const session = { sim: { compression: { locksInput: false } } } as unknown as Session;
    const sample = { active: true, inputLocked: false } as unknown as ReplayControlSample;
    const router = createCommandRouter(
      routerPorts({
        controls,
        session: () => session,
        inventory: () => inventory,
        replaying: () => true,
        replaySample: () => sample,
        // The viewer watches the replay with the pointer free.
        pointerLocked: () => false,
        menuPointer: () => false,
      }),
    );
    expect(router.controls.blocking!()).toBe(true);
  });

  it('throws from the simulated eye, not a view eye that the ADS blend moves with the frame rate', () => {
    const inventory = new Inventory(registry);
    const item = inventory.create(registry.items.keys().next().value!);
    const simulatedEye: Vec3 = [2, 10, 3];
    const session = {
      playerEye: () => simulatedEye,
      clearPlayerPoint: (point: Vec3) => point,
      playerLookDirection: () => [0, 0, -1],
      physicalSolid: () => false,
    } as unknown as Session;
    const router = createCommandRouter(
      routerPorts({ session: () => session, inventory: () => inventory, scale: { blockSize: 2, minCy: 0 } }),
    );
    expect(router.itemThrowFlight(item, 'right', 1).points[0]).toEqual([4, 20, 6]);
  });

  it('picks a modelled ground item from content alone, whatever models the renderer has loaded', () => {
    const inventory = new Inventory(registry);
    const modelled = [...registry.items.values()].find(
      (def) => def.model !== undefined && registry.models.has(def.model) && def.pileDisplay === undefined,
    );
    if (!modelled) {
      throw new Error('The fixture needs a modelled item drawn in a regular pile');
    }
    const item = inventory.create(modelled.id);
    expect(inventory.add(item, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    const session = {
      inventory,
      entities: inventory.entities,
      vehicleParts: { near: () => [], partsOf: () => [] },
      ladderHold: { on: false },
      actorStore: new Map(),
    } as unknown as Session;
    const router = createCommandRouter(
      routerPorts({
        session: () => session,
        inventory: () => inventory,
        pick: { ...routerPorts({}).pick, isSolid: () => false, isOpaque: () => false },
      }),
    );
    // Down through the pile's first cell, which the item laid first covers whatever its footprint.
    const firstCell: Vec3 = [0.5 / PILE_GRID.w, 0.9, 0.5 / PILE_GRID.h];
    expect(router.interactionTargetAt(firstCell, [0, -1, 0])).toMatchObject({ kind: 'item', item });
  });

  it('replays a recorded stance gesture as the stance toggle, not as a press for the live recogniser', () => {
    const controls = new PlayerControls({ playing: () => true, viewerInputAllowed: () => true, held: () => false });
    const recogniserPresses: string[] = [];
    // A live press reaches the crouch recogniser through the routed gameplay command, with everything open.
    const session = {
      sim: { actions: { cancelWaitForMovement: () => undefined }, dead: false, compression: { locksInput: false } },
    } as unknown as Session;
    const router = createCommandRouter(
      routerPorts({
        controls,
        session: () => session,
        sim: () => ({ time: 0, body: { actionRefusal: undefined } }) as unknown as Pick<Simulation, 'time' | 'body'>,
        replaying: () => true,
        worldReady: () => true,
        inputContext: () => 'play',
        presentation: {
          ...routerPorts({}).presentation,
          spectatorAllows: () => true,
          locomotionPressed: () => undefined,
          // Every modal UI is closed, so the press falls through to gameplay.
          modal: {
            ...routerPorts({}).presentation.modal,
            readingOpen: () => false,
            screenOpen: () => false,
            mainMenuOpen: () => false,
          },
          debugCommand: () => false,
          debugRelease: () => false,
          hintCommand: () => false,
        },
        liveGestures: {
          ...routerPorts({}).liveGestures,
          crouchProne: { keyDown: (action) => recogniserPresses.push(action), keyUp: unused },
        },
      }),
    );
    const sample = {
      active: true,
      inputLocked: false,
      intent: { forward: 0, strafe: 0, jump: false, sprint: false, useDominantHeld: false },
      yaw: 0,
      pitch: 0,
      walking: false,
      descending: false,
      worldReady: true,
      compression: 1,
    } as unknown as ReplayControlSample;
    router.dispatchReplayAction({ tick: 1, action: 'player.crouch-toggle', phase: 'down', context: 'play' }, sample);
    expect(controls.consumeStanceToggle()).toBe('crouch');
    expect(recogniserPresses).toEqual([]);
  });

  it('plays a press made after the last tick without undoing the look that tick left', () => {
    const controls = new PlayerControls({ playing: () => true, viewerInputAllowed: () => true, held: () => false });
    // Only the recorder's inputs are played, so it needs no real start state.
    const recorder = new InputReplayRecorder({} as SaveSnapshot, 10);
    const intent = { forward: 0, right: 0, jump: false, sprint: false, walk: false };
    recorder.recordTick({
      active: true,
      inputLocked: false,
      intent: { ...intent, useDominant: false, useDominantHeld: false, useOff: false, useOffHeld: false },
      yaw: 0,
      pitch: 0.5,
      walking: false,
      descending: false,
      worldReady: true,
    });
    recorder.queueAction('movement.walk-toggle', 'down', 'play', { inSnapshot: true });
    let sample: ReplayControlSample | undefined;
    const session = {
      sim: { compression: { c: 1 }, actions: { cancelWaitForMovement: () => undefined }, dead: false },
    } as unknown as Session;
    const player: InputReplayPlayer = new InputReplayPlayer(recorder.copyInputs(), (action, at) =>
      router.dispatchReplayAction(action, at),
    );
    const router = createCommandRouter(
      routerPorts({
        controls,
        session: () => session,
        sim: () => ({ time: 0, body: { actionRefusal: undefined } }) as unknown as Pick<Simulation, 'time' | 'body'>,
        replaying: () => true,
        replayPlayer: () => player,
        replaySample: () => sample,
        setReplaySample: (next) => {
          sample = next;
        },
        worldReady: () => true,
        inputContext: () => 'play',
        presentation: {
          ...routerPorts({}).presentation,
          spectatorAllows: () => true,
          locomotionPressed: () => undefined,
          modal: {
            ...routerPorts({}).presentation.modal,
            readingOpen: () => false,
            screenOpen: () => false,
            mainMenuOpen: () => false,
          },
          debugCommand: () => false,
          hintCommand: () => false,
        },
      }),
    );

    router.controls.sampleAtPlayerTick!(0, {} as never, 0, 1);
    // The tick moves the view, as recoil past the aim's own range does.
    router.controls.adjustPitch!(0.25);
    player.dispatchEndActions();

    expect(controls.walking).toBe(true);
    expect(controls.pitch).toBeCloseTo(0.75);
  });

  it('records no raw emote key, so a replay cannot reopen the ring and perform an emote the run never chose', () => {
    const recorded: string[] = [];
    const ring: string[] = [];
    const session = {
      ledge: { climbing: false },
      sim: {
        actions: { cancelWaitForMovement: () => undefined },
        dead: false,
        compression: { locksInput: false, admitKey: () => true },
      },
    } as unknown as Session;
    const router = createCommandRouter(
      routerPorts({
        session: () => session,
        sim: () => ({ time: 0, body: { actionRefusal: undefined } }) as unknown as Pick<Simulation, 'time' | 'body'>,
        worldReady: () => true,
        inputContext: () => 'play',
        recorder: () =>
          ({ queueAction: (action: string) => recorded.push(action) }) as unknown as ReturnType<
            CommandRouterPorts['recorder']
          >,
        presentation: {
          ...routerPorts({}).presentation,
          spectatorAllows: () => true,
          locomotionPressed: () => undefined,
          modal: {
            ...routerPorts({}).presentation.modal,
            readingOpen: () => false,
            screenOpen: () => false,
            mainMenuOpen: () => false,
          },
          debugCommand: () => false,
          debugRelease: () => false,
          hintCommand: () => false,
        },
        liveGestures: {
          ...routerPorts({}).liveGestures,
          emote: { keyDown: () => ring.push('open'), keyUp: () => ring.push('release') },
        },
      }),
    );
    router.dispatchInputCommand({ action: 'emote.menu', phase: 'down', at: 0 });
    router.dispatchInputCommand({ action: 'emote.menu', phase: 'up', at: 100 });
    expect(ring).toEqual(['open', 'release']);
    expect(recorded).toEqual([]);
  });

  it("gives a debug key's release to the debug tools ahead of the body's refusal", () => {
    const released: string[] = [];
    const cancelled: string[] = [];
    const router = createCommandRouter(
      routerPorts({
        // A body that refuses every action, so only the debug tools' turn ahead of that refusal sees the release.
        sim: () => ({ time: 0, body: { actionRefusal: 'too dazed' } }) as unknown as Pick<Simulation, 'time' | 'body'>,
        worldReady: () => true,
        inputContext: () => 'driving',
        presentation: {
          ...routerPorts({}).presentation,
          spectatorAllows: () => true,
          debugRelease: (action) => {
            released.push(action);
            return true;
          },
          hintCommand: () => false,
        },
        liveGestures: { ...routerPorts({}).liveGestures, cancelHeld: () => cancelled.push('held') },
      }),
    );
    router.dispatchInputCommand({ action: 'drive.throttle-up', phase: 'up', at: 0 });
    expect(released).toEqual(['drive.throttle-up']);
    expect(cancelled).toEqual([]);
  });

  it("enters the emote ring's gun mode and offers its press check for a gun held only in the off hand", () => {
    // The fixture clip makes the rifle press-checkable whatever clip its shipped model carries.
    const clipped = baseRegistry();
    const rifleModelId = clipped.items.get('rifle_assault')!.model!;
    const rifleModel = clipped.models.get(rifleModelId)!;
    const still = { turnDegrees: { pitch: 0, yaw: 0, roll: 0 }, offHand: 'grip' as const };
    const pressCheck = { easing: 'linear' as const, keys: [still, { ...still, intoSimSeconds: simSeconds(1) }] };
    clipped.models.set(rifleModelId, { ...rifleModel, gun: { ...rifleModel.gun!, pressCheck } });
    const inventory = new Inventory(clipped);
    const rifle = inventory.create('rifle_assault');
    expect(inventory.add(rifle, { kind: 'hand', side: offSide(inventory.character) })).toBe(true);
    const firearms = new FirearmMechanics(inventory, new HandlingQueue(inventory), {
      blockSize: 1,
      isSolid: () => false,
      pose: () => undefined,
      onEjection: () => undefined,
      onCommittedShot: () => undefined,
    });
    const session = {
      sim: {
        compression: { locksInput: false, refusesKeys: false },
        paused: false,
        dead: false,
        body: { actionRefusal: undefined },
      },
      throwCharge: { startedAt: undefined },
      firearms,
    } as unknown as Session;
    const router = createCommandRouter(
      routerPorts({
        session: () => session,
        inventory: () => inventory,
        pointerLocked: () => true,
        menuPointer: () => false,
      }),
    );
    expect(router.emotes.mode('gun')).toBe(true);
    expect(router.emotes.emote('press-check')).toBe(true);
  });

  describe('reload press during a compression ramp-down', () => {
    const rampingDown = (): Compression => {
      const compression = new Compression(longActionLimits(COMPRESSION_CAPS_FIXTURE.wait));
      compression.start(undefined, 'long-action');
      for (let frame = 0; frame < 600 && compression.c < compression.limits.cap; frame++) {
        planRealFrame(compression, realSeconds(1 / 60));
      }
      compression.stop();
      planRealFrame(compression, realSeconds(1 / 60));
      return compression;
    };
    const reloadRouter = (compression: Compression, loadRefusal: string | undefined) => {
      const session = {
        sim: { compression, paused: false, dead: false, time: 0, body: { actionRefusal: undefined } },
        throwCharge: { startedAt: undefined },
        queue: { busy: false },
        ladderHold: { hand: () => undefined },
        firearms: {
          busy: false,
          reloadableUid: () => 1,
          reloadsInOneAction: () => false,
          loadNext: () => loadRefusal,
          cock: () => undefined,
          removeMagazine: () => undefined,
          stillLoaded: () => false,
          cancelLoad: () => undefined,
        },
        magazines: { reloadableUid: () => undefined },
      } as unknown as Session;
      const controls = new PlayerControls({ playing: () => true, viewerInputAllowed: () => true, held: () => false });
      const router = createCommandRouter(
        routerPorts({
          controls,
          session: () => session,
          pointerLocked: () => true,
          menuPointer: () => false,
          inputContext: () => 'play',
        }),
      );
      return { router, reload: controls.reload };
    };
    const { hold } = RELOAD_GESTURE_MS;

    it('keeps the ramp for a short single tap, which has no action', () => {
      const compression = rampingDown();
      const before = compression.c;
      expect(before).toBeGreaterThan(1);
      const { router, reload } = reloadRouter(compression, undefined);
      reload.keyDown(0, router.reloadBinding());
      reload.keyUp(hold / 2);
      reload.advance(hold * 4, router.reloadBinding());
      expect(compression.c).toBe(before);
    });

    it('keeps the ramp when the owner refuses a held reload', () => {
      const compression = rampingDown();
      const before = compression.c;
      expect(before).toBeGreaterThan(1);
      const { router, reload } = reloadRouter(compression, 'full');
      reload.keyDown(0, router.reloadBinding());
      reload.advance(hold * 2, router.reloadBinding());
      expect(compression.c).toBe(before);
    });

    it('ends the ramp when a held reload is admitted', () => {
      const compression = rampingDown();
      expect(compression.c).toBeGreaterThan(1);
      const { router, reload } = reloadRouter(compression, undefined);
      reload.keyDown(0, router.reloadBinding());
      reload.advance(hold * 2, router.reloadBinding());
      expect(compression.c).toBe(1);
    });
  });
});

describe('command router casts', () => {
  const magicRegistry = baseRegistryWith([fixtureMagicSource()]);
  const castScale = makeScale(0.5);
  const solid = (_x: number, y: number) => y === 0;

  /** A live session driven through the router, as play drives it, with a focus in `hand`. */
  const castRouter = (hand: 'dominant' | 'off') => {
    const controls = new PlayerControls({ playing: () => true, viewerInputAllowed: () => true, held: () => false });
    const recorded: string[] = [];
    let enqueued = 0;
    const nextTick = new PlayerTickActions();
    let session: Session | undefined;
    const live = () => session!;
    const router = createCommandRouter(
      routerPorts({
        registry: magicRegistry,
        controls,
        session: live,
        inventory: () => live().inventory,
        sim: () => live().sim,
        worldReady: () => true,
        inputContext: () => 'play',
        recorder: () => ({ queueAction: (action) => recorded.push(action), recordTick: () => true }),
        pendingPlayerTickActions: {
          enqueue: (action) => {
            enqueued += 1;
            nextTick.enqueue(action);
          },
          applyAtNextTick: () => nextTick.applyAtNextTick(),
        },
        scale: { blockSize: castScale.blockSize, minCy: 0 },
        pick: { worldSeed: 0, isSolid: solid, isOpaque: solid },
        presentation: {
          ...routerPorts({}).presentation,
          notice: () => undefined,
          spectatorAllows: () => true,
          locomotionPressed: () => undefined,
          modal: {
            ...routerPorts({}).presentation.modal,
            readingOpen: () => false,
            screenOpen: () => false,
            mainMenuOpen: () => false,
          },
          debugCommand: () => false,
          debugRelease: () => false,
          hintCommand: () => false,
        },
        liveGestures: { ...routerPorts({}).liveGestures, offHandUse: { keyDown: () => false, keyUp: () => undefined } },
      }),
    );
    session = createSession({
      registry: magicRegistry,
      actorFigureFiles: stackActorFigureFiles(magicRegistry),
      world: new World(),
      scale: castScale,
      seed: 71,
      start: 43_200,
      spawn: [0, 1, 0],
      isSolid: solid,
      isOpaque: solid,
      ready: () => true,
      controls: router.controls,
      audio: { play: () => undefined },
      notice: () => undefined,
      refusal: () => undefined,
      onRead: () => undefined,
    });
    session.sim.paused = false;
    session.character.initializeMagic(fixtureMagicGrants());
    const side = hand === 'dominant' ? dominantSide(session.character) : offSide(session.character);
    const wand = session.inventory.create(FIXTURE_WAND);
    if (!session.inventory.add(wand, { kind: 'hand', side })) {
      throw new Error('Fixture caster could not hold the wand');
    }
    const { castCharge } = session;
    const frames = (count: number) => {
      for (let frame = 0; frame < count; frame++) {
        live().frame(1 / 60);
      }
    };
    const command = (phase: 'down' | 'up') => router.dispatchInputCommand({ action: 'hand.use-off', phase, at: 0 });
    return {
      router,
      session,
      side,
      wand,
      commits: () => recorded.filter((action) => action === 'cast.commit').length,
      recorded,
      enqueued: () => enqueued,
      frames,
      press: () => (hand === 'dominant' ? controls.pressDominantUse() : command('down')),
      release: () => (hand === 'dominant' ? controls.releaseDominantUse() : command('up')),
      /** Holds until the preparation is done, a frame at a time. */
      prepare: () => {
        for (let frame = 0; frame < 600 && !castCharge.ready(live().sim.time); frame++) {
          frames(1);
        }
        if (!castCharge.ready(live().sim.time)) {
          throw new Error('Fixture cast never prepared');
        }
      },
    };
  };

  it.each(['dominant', 'off'] as const)(
    'casts the %s hand focus once, at its own release, with the focus kept in that hand',
    (hand) => {
      const h = castRouter(hand);
      h.press();
      h.frames(1);
      expect(h.session.castCharge.hand).toBe(h.side);
      h.prepare();
      h.release();
      h.frames(3);
      expect(h.commits()).toBe(1);
      expect(h.session.actors.castVolleys.length + h.session.actors.castProjectiles.length).toBeGreaterThan(0);
      expect(h.session.inventory.hands[h.side]?.uid).toBe(h.wand.uid);
    },
  );

  it('casts nothing for a release before the preparation is done', () => {
    const h = castRouter('dominant');
    h.press();
    h.frames(1);
    expect(h.session.castCharge.active).toBe(true);
    h.release();
    h.frames(3);
    expect([h.commits(), h.enqueued(), h.session.castCharge.active]).toEqual([0, 0, false]);
  });

  it('drops a prepared cast on a cancel, through the recording, so the release casts nothing', () => {
    const h = castRouter('off');
    h.press();
    h.prepare();
    h.router.cancelCast();
    h.frames(1);
    expect(h.recorded).toContain('cast.cancel');
    expect(h.session.castCharge.active).toBe(false);
    h.release();
    h.frames(3);
    expect(h.commits()).toBe(0);
  });

  it('drops a prepared cast when a blow knocks the caster out', () => {
    const h = castRouter('dominant');
    h.press();
    h.prepare();
    h.session.sim.body.impact(30, 'torso', { kind: 'blunt' });
    h.session.sim.body.impact(30, 'torso', { kind: 'blunt' });
    expect(h.session.sim.body.actionRefusal).toBeDefined();
    h.frames(1);
    expect(h.session.castCharge.active).toBe(false);
    h.release();
    h.frames(3);
    expect(h.commits()).toBe(0);
  });

  it('casts the dominant focus in throwing stance without borrowing the occupied off hand or throwing either item', () => {
    const h = castRouter('dominant');
    const other = h.session.inventory.create(FIXTURE_WAND);
    expect(h.session.inventory.add(other, { kind: 'hand', side: offSide(h.session.character) })).toBe(true);
    h.router.setThrowingStance(true);
    h.press();
    h.frames(1);
    expect(h.session.throwCharge.active).toBe(false);
    expect(h.session.castCharge.hand).toBe(h.side);
    h.prepare();
    h.release();
    h.frames(3);
    expect(h.commits()).toBe(1);
    expect(h.session.inventory.hands[h.side]?.uid).toBe(h.wand.uid);
    expect(h.session.inventory.hands[offSide(h.session.character)]?.uid).toBe(other.uid);
    expect(h.session.actors.castVolleys[0]?.request.sourceItemUid).toBe(h.wand.uid);
  });
});

describe('held activation through inventory and quickbar', () => {
  const activationFixture = (type = [...registry.items.values()].find((item) => item.explosive)!.id) => {
    const notices: Parameters<CommandRouterPorts['presentation']['refusal']>[0][] = [];
    let session: Session;
    const ports = routerPorts({
      session: () => session,
      inventory: () => session.inventory,
      sim: () => session.sim,
      inputContext: () => 'play',
      pick: { worldSeed: 1, isSolid: () => false, isOpaque: () => false },
    });
    const router = createCommandRouter({
      ...ports,
      presentation: {
        ...ports.presentation,
        notice: (text) => notices.push(text),
        refusal: (text) => notices.push(text),
      },
    });
    session = createSession({
      registry,
      actorFigureFiles: stackActorFigureFiles(registry),
      world: new World(),
      scale: makeScale(0.5),
      seed: 1,
      start: 43_200,
      spawn: [0, 1, 0],
      isSolid: (_x, y) => y < 0,
      isOpaque: () => false,
      ready: () => true,
      controls: router.controls,
      audio: { play: () => undefined },
      notice: (text) => notices.push(text),
      refusal: (text) => notices.push(text),
      onRead: () => undefined,
    });
    const item = session.inventory.create(type);
    if (!session.inventory.add(item, { kind: 'hand', side: 'right' })) {
      throw new Error('The activation fixture item must fit the hand');
    }
    session.quickbar.assign(0, item);
    const activate = (surface: 'inventory' | 'quickbar') =>
      surface === 'inventory'
        ? router.dispatchScreenCommand({ kind: 'inventory.activate', itemUid: item.uid })
        : router.quickbarHold(0);
    return { session, item, activate, notices };
  };

  it.each(['inventory', 'quickbar'] as const)(
    'uses the held pin action from %s without losing fuse ownership',
    (surface) => {
      const { session, item, activate } = activationFixture();
      expect(session.fuses.state(item)).toBe('in');
      activate(surface);
      expect(session.fuses.state(item)).toBe('pulled');
      activate(surface);
      expect(session.fuses.state(item)).toBe('in');
      expect(session.inventory.locate(item)?.kind).toBe('hand');
    },
  );

  it('refuses pin activation on a recovered burning explosive with the fuse reason', () => {
    const { session, item, activate, notices } = activationFixture();
    activate('inventory');
    expect(session.inventory.move(item, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    session.fuses.advance(0, (subject) => session.inventory.locate(subject)?.kind === 'hand');
    expect(session.fuses.state(item)).toBe('burning');
    expect(session.inventory.move(item, { kind: 'hand', side: 'right' }).ok).toBe(true);
    activate('inventory');
    expect(notices.at(-1)).toBe(actionText(registry).play.fuseBurning);
    expect(session.fuses.state(item)).toBe('burning');
  });

  it('does not turn inventory activation of a firearm into a world attack', () => {
    const firearm = [...registry.items.values()].find((item) => item.firearm)!;
    const { activate } = activationFixture(firearm.id);
    expect(activate('inventory')).toBe(coreMessage(registry, 'noActivation', { item: firearm.name.toLowerCase() }));
  });
});

describe('a throw from the body pressed to a one-block wall', () => {
  const scale = makeScale(0.5);
  const WallZ = -4;
  const walled = (_x: number, y: number, z: number) => y === 0 || z === WallZ;

  it('releases the throw on the thrower side of the wall and lands it there, not inside the wall', () => {
    let forward = false;
    let noclip = false;
    const controls = new PlayerControls({
      playing: () => true,
      viewerInputAllowed: () => true,
      held: (action) => forward && action === 'movement.forward',
    });
    let session: Session | undefined;
    const live = () => session!;
    const router = createCommandRouter(
      routerPorts({
        controls,
        session: live,
        inventory: () => live().inventory,
        sim: () => live().sim,
        scale: { blockSize: scale.blockSize, minCy: 0 },
      }),
    );
    session = createSession({
      registry,
      actorFigureFiles: stackActorFigureFiles(registry),
      world: new World(),
      scale,
      seed: 71,
      start: 43_200,
      spawn: [0.5, 1, -1],
      isSolid: walled,
      isOpaque: walled,
      ready: () => true,
      controls: router.controls,
      debug: () => ({ noclip, stepNoclip: () => undefined }),
      audio: { play: () => undefined },
      notice: () => undefined,
      refusal: () => undefined,
      onRead: () => undefined,
    });
    session.sim.paused = false;
    const item = session.inventory.create(registry.items.keys().next().value!);
    expect(session.inventory.add(item, { kind: 'hand', side: 'right' })).toBe(true);
    const frames = (count: number) => {
      for (let frame = 0; frame < count; frame++) {
        live().frame(1 / 60);
      }
    };
    frames(1);
    controls.requestStanceToggle('crouch');
    forward = true;
    frames(240);
    forward = false;
    frames(1);
    expect(session.body.pos[2] - session.body.halfWidth).toBeCloseTo(WallZ + 1, 2);
    // Crouching leans the eye to the wall, and a steep downward look in throwing stance swings the hand past it.
    router.toggleThrowingStance();
    controls.adjustPitch(-1.3);
    const releaseCell = (flight: { points: Vec3[] }) => Math.floor(flight.points[0]![2] / scale.blockSize);
    // Noclip lifts the body's rules, so the release starts inside the wall: the case the clamp exists for.
    noclip = true;
    const unclamped = router.itemThrowFlight(item, 'right', 6);
    expect(releaseCell(unclamped)).toBe(WallZ);
    expect(unclamped.landing).toBeUndefined();
    noclip = false;
    const cleared = router.itemThrowFlight(item, 'right', 6);
    expect(releaseCell(cleared)).toBeGreaterThan(WallZ);
    expect(cleared.landing?.[2]).toBeGreaterThan(WallZ);
  });
});

describe('command router cables', () => {
  /** Frames enough to run a fixture's plug or unplug job to its end. */
  const PlugFrames = (JOB_SECONDS + 1) * 60;
  /** A live cable fixture driven through the router, with a cable in the off hand and the shed lamp aimed at. */
  const cableRouter = ({
    coilHand,
    restore,
    recorder,
    replay,
    placements,
    build = cableFixture,
    held = () => false,
    lookAt = (f) => {
      const target = f.piece(shedLamp);
      return [0, 1, 2].map((axis) => target.pos[axis]! + target.size[axis]! / 2) as [number, number, number];
    },
  }: {
    coilHand?: 'left' | 'right';
    restore?: SaveSnapshot;
    recorder?: InputReplayRecorder;
    replay?: ReplayInputData;
    placements?: Parameters<typeof cableFixture>[2];
    build?: typeof cableFixture;
    held?: ConstructorParameters<typeof PlayerControls>[0]['held'];
    /** Where the player first looks, in blocks. */
    lookAt?: (f: ReturnType<typeof cableFixture>) => readonly [number, number, number];
  } = {}) => {
    const controls = new PlayerControls({ playing: () => true, viewerInputAllowed: () => true, held });
    const nextTick = new PlayerTickActions();
    let f: ReturnType<typeof cableFixture> | undefined;
    let replaySample: ReplayControlSample | undefined;
    const live = () => f!.session;
    const router = createCommandRouter(
      routerPorts({
        registry: cableRegistry,
        controls,
        session: live,
        inventory: () => live().inventory,
        sim: () => live().sim,
        worldReady: () => true,
        inputContext: () => 'play',
        recorder: () => recorder ?? { queueAction: () => undefined, recordTick: () => true },
        replaying: () => replay !== undefined,
        replayPlayer: () => player,
        replaySample: () => replaySample,
        setReplaySample: (sample) => {
          replaySample = sample;
        },
        pendingPlayerTickActions: {
          enqueue: (action) => nextTick.enqueue(action),
          applyAtNextTick: () => nextTick.applyAtNextTick(),
        },
        scale: { blockSize: CABLE_BLOCK_SIZE, minCy: 0 },
        pick: { worldSeed: 0, isSolid: (_x, y) => y === 0, isOpaque: () => false },
        presentation: {
          ...routerPorts({}).presentation,
          notice: () => undefined,
          spectatorAllows: () => true,
          noPrimaryAction: () => undefined,
          locomotionPressed: () => undefined,
          modal: {
            ...routerPorts({}).presentation.modal,
            readingOpen: () => false,
            screenOpen: () => false,
            mainMenuOpen: () => false,
          },
          debugCommand: () => false,
          debugRelease: () => false,
          hintCommand: () => false,
        },
        liveGestures: { ...routerPorts({}).liveGestures, offHandUse: { keyDown: () => false, keyUp: () => undefined } },
      }),
    );
    const player =
      replay && new InputReplayPlayer(replay, (action, sample) => router.dispatchReplayAction(action, sample));
    f = build(restore, undefined, placements, { input: router.controls });
    const side = coilHand ?? offSide(f.session.character);
    if (!restore) {
      f.holdCable(undefined, side);
    }
    const look = (point: readonly [number, number, number]) => {
      const eye = f!.session.playerEye();
      const [dx, dy, dz] = [0, 1, 2].map((axis) => point[axis]! - eye[axis]!);
      controls.yaw = Math.atan2(-dx!, -dz!);
      controls.pitch = Math.asin(dy! / Math.hypot(dx!, dy!, dz!));
    };
    look(lookAt(f));
    const aimed = () => router.interactionTargetAt(live().playerEye(), live().playerLookDirection());
    const frames = (count: number) => {
      for (let frame = 0; frame < count; frame++) {
        live().frame(1 / 60);
      }
    };
    const command = (phase: 'down' | 'up') => router.dispatchInputCommand({ action: 'hand.use-off', phase, at: 0 });
    return { f, router, controls, target: f.piece(shedLamp), aimed, command, frames, look, player };
  };

  it.each(['left', 'right'] as const)(
    'replays a released and a held plug from the %s hand, a remote press and an unplug to the same state',
    async (coilHand) => {
      // The box is authored and already paired, so the other hand's remote only has to be pressed.
      const boxed = [...devices, authoredBox];
      const setup = cableFixture(undefined, undefined, boxed);
      const remoteHand = coilHand === 'left' ? 'right' : 'left';
      const remote = setup.holdCable(REMOTE, remoteHand);
      arrange(setup.session.cables.pressRemote(remoteHand, remote, setup.piece(authoredBox)), 'pair');
      setup.finish();
      setup.holdCable(undefined, coilHand);
      const start = setup.snapshot();
      const recorder = new InputReplayRecorder(start);
      const live = cableRouter({ coilHand, restore: structuredClone(start), recorder, placements: boxed });
      // The off hand is a bound key; the dominant hand is the pointer, which drives the controls directly.
      const press = (hand: 'left' | 'right', phase: 'down' | 'up') => {
        if (hand === offSide(live.f.session.character)) {
          live.router.dispatchInputCommand({ action: 'hand.use-off', phase, at: 0 });
        } else if (phase === 'down') {
          live.controls.pressDominantUse();
        } else {
          live.controls.releaseDominantUse();
        }
      };
      const box = () => live.f.power.control(live.f.piece(authoredBox))!.enabled;
      const before = box();
      live.frames(1);
      press(coilHand, 'down');
      live.frames(2);
      press(coilHand, 'up');
      live.frames(2);
      expect(live.f.session.entities.leadPiece()).toBeUndefined();
      press(coilHand, 'down');
      live.frames(PlugFrames);
      press(coilHand, 'up');
      const lead = live.f.session.entities.leadPiece()!;
      press(remoteHand, 'down');
      live.frames(2);
      press(remoteHand, 'up');
      live.frames(2);
      expect(box()).toBe(!before);
      const { itemUid, socket } = lead.lead;
      live.router.dispatchScreenCommand({ kind: 'cable.unplug', entityUid: lead.entity.uid, itemUid, socket });
      live.frames(PlugFrames);
      expect(live.f.session.entities.leadPiece()).toBeUndefined();

      const again = cableRouter({ restore: structuredClone(start), replay: recorder.copyInputs(), placements: boxed });
      for (let frame = 0; !again.player!.finished && frame < PlugFrames * 4; frame++) {
        again.frames(1);
      }
      expect(again.player!.finished).toBe(true);
      expect(await replayStateFingerprint(again.f.snapshot())).toBe(await replayStateFingerprint(live.f.snapshot()));
    },
  );

  it('starts the unplug a recorded command names', () => {
    const { f, router, target: host, command, frames } = cableRouter();
    command('down');
    frames(1);
    f.finish();
    const { itemUid, socket } = f.session.entities.leadPiece()!.lead;
    expect(
      router.dispatchScreenCommand({ kind: 'cable.unplug', entityUid: host.uid, itemUid, socket }),
    ).toBeUndefined();
    f.finish();
    expect(f.session.entities.leadPiece()).toBeUndefined();
  });

  it.each([
    ['held to the end plugs the cable in', false, true],
    ['released early plugs nothing', true, false],
  ])("an off hand's use %s", (_, release, plugged) => {
    const { f, target, aimed, command, frames } = cableRouter();
    expect(aimed()).toMatchObject({ entity: target });
    command('down');
    frames(1);
    expect(f.session.queue.jobs.length).toBe(1);
    if (release) {
      command('up');
    }
    frames(1);
    f.finish();
    expect(f.session.entities.leadPiece() !== undefined).toBe(plugged);
  });

  /** The middle of the generator's filler box, and a point on its top beside the box. */
  const filler = (f: ReturnType<typeof cableFixture>, aside = 0): [number, number, number] => {
    const piece = f.piece(pourPlacements[0]!);
    const { min, max } = fillerBoxes(piece, base.furniture.get(GENERATOR)!)[0]!;
    return [(min[0] + max[0]) / 2 - aside, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  };
  const pourRouter = (options: Parameters<typeof cableRouter>[0] = {}) =>
    cableRouter({
      ...options,
      placements: pourPlacements,
      build: (restore, _start, _placements, extra) => pourFixture({ restore, ...extra }),
      lookAt: filler,
    });

  it.each([
    ['lit', true],
    ['unlit', false],
  ])('leaves the use of a held oil lamp, %s, to the lamp at a filler', (_, lit) => {
    const setup = pourFixture();
    const lampHand = offSide(setup.session.character);
    const lamp = setup.holdCan('oil_lamp', lampHand);
    setup.holdCan('lighter', lampHand === 'left' ? 'right' : 'left');
    lamp.on = lit;
    if (lit) {
      lamp.litAtGameTimestamp = setup.session.sim.calendar;
    }
    const live = pourRouter({ coilHand: lampHand, restore: structuredClone(setup.snapshot()) });
    const held = () => live.f.session.inventory.hands[lampHand]!;
    live.frames(1);
    live.look(filler(live.f));
    live.frames(1);
    expect(live.aimed()).toMatchObject({ part: FILLER_PART });
    const atFiller = { kind: 'generator', entity: live.f.piece(pourPlacements[0]!) } as const;
    expect(live.f.session.pours.fillerAdmission(lampHand, atFiller)).toBeUndefined();
    live.command('down');
    live.frames(1);
    expect(Boolean(held().on)).toBe(!lit);
  });

  it.each(['left', 'right'] as const)(
    'pours from the %s hand while its use is held, through turning round until walking out of reach, and replays',
    async (side) => {
      const setup = pourFixture();
      setup.holdCan(undefined, side);
      const start = setup.snapshot();
      const recorder = new InputReplayRecorder(start);
      let back = false;
      const live = pourRouter({
        coilHand: side,
        restore: structuredClone(start),
        recorder,
        held: (action) => back && action === 'movement.back',
      });
      const press = (phase: 'down' | 'up') => {
        if (side === offSide(live.f.session.character)) {
          live.router.dispatchInputCommand({ action: 'hand.use-off', phase, at: 0 });
        } else if (phase === 'down') {
          live.controls.pressDominantUse();
        } else {
          live.controls.releaseDominantUse();
        }
      };
      const can = () => live.f.session.inventory.hands[side]!;
      const piece = () => live.f.piece(pourPlacements[0]!);
      const full = volumeOf(can());
      const part = () => {
        const target = live.aimed();
        return target?.kind === 'furniture' ? target.part : undefined;
      };
      live.frames(1);
      // The generator's own body takes no pour, only its filler.
      live.look(filler(live.f, 0.6));
      live.frames(1);
      expect(live.aimed()).toMatchObject({ kind: 'furniture', entity: piece() });
      expect(part()).not.toBe(FILLER_PART);
      press('down');
      live.frames(60);
      expect(live.f.session.queue.busy).toBe(false);
      expect(volumeOf(can())).toBe(full);
      press('up');
      live.frames(1);
      live.look(filler(live.f));
      live.frames(1);
      expect(part()).toBe(FILLER_PART);
      press('down');
      live.frames(60);
      expect(volumeOf(can())).toBeLessThan(full);
      // Letting go in reach stops the pour.
      press('up');
      live.frames(2);
      const letGo = volumeOf(can());
      live.frames(60);
      expect(volumeOf(can())).toBe(letGo);
      expect(live.f.session.queue.busy).toBe(false);
      press('down');
      live.frames(60);
      const afterAim = volumeOf(can());
      expect(afterAim).toBeLessThan(letGo);
      live.controls.yaw += Math.PI;
      live.frames(60);
      expect(part()).not.toBe(FILLER_PART);
      expect(volumeOf(can())).toBeLessThan(afterAim);
      // Facing the generator again, so that stepping back walks straight away from it.
      live.controls.yaw -= Math.PI;
      back = true;
      for (let frame = 0; live.f.session.inventory.canReachEntity(piece()) && frame < 600; frame++) {
        live.frames(1);
      }
      back = false;
      expect(live.f.session.inventory.canReachEntity(piece())).toBe(false);
      // The step that was running ends here, and moves nothing.
      const outOfReach = volumeOf(can());
      live.frames(60);
      expect(volumeOf(can())).toBe(outOfReach);
      expect(outOfReach).toBeGreaterThan(0);
      expect(live.f.session.queue.busy).toBe(false);
      press('up');
      live.frames(2);

      const again = pourRouter({ restore: structuredClone(start), replay: recorder.copyInputs() });
      for (let frame = 0; !again.player!.finished && frame < 900; frame++) {
        again.frames(1);
      }
      expect(again.player!.finished).toBe(true);
      expect(await replayStateFingerprint(again.f.snapshot())).toBe(await replayStateFingerprint(live.f.snapshot()));
    },
  );

  it("replays a held pour at a vehicle's filler cap to the same contents", () => {
    const setup = pourFixture();
    const side = offSide(setup.session.character);
    setup.holdCan(DIESEL_CAN, side);
    const parked = parkAtFiller(setup);
    const start = setup.snapshot();
    const recorder = new InputReplayRecorder(start);
    const options = { coilHand: side, lookAt: () => parked.cap } as const;
    const live = pourRouter({ ...options, restore: structuredClone(start), recorder });
    const contents = (f: ReturnType<typeof cableFixture>) => {
      const { inventory } = f.session;
      const fitted = inventory.vehicles.get(parked.vehicleId)!.fittings.map(({ item }) => item);
      return [volumeOf(inventory.hands[side]!), ...fitted.map(volumeOf)];
    };
    live.frames(1);
    // The eye moves in the first frame, so aim again from where it settles.
    for (let settle = 0; settle < 2; settle++) {
      live.look(parked.cap);
      live.frames(1);
    }
    expect(live.aimed()).toMatchObject({ kind: 'vehicle', filler: {} });
    const before = contents(live.f);
    live.command('down');
    live.frames(60);
    live.command('up');
    live.frames(2);
    expect(contents(live.f)).not.toEqual(before);

    const again = pourRouter({ ...options, restore: structuredClone(start), replay: recorder.copyInputs() });
    for (let frame = 0; !again.player!.finished && frame < 900; frame++) {
      again.frames(1);
    }
    expect(again.player!.finished).toBe(true);
    expect(contents(again.f)).toEqual(contents(live.f));
  });

  /** Puts the body out, whatever its hands were doing. */
  const knockOut = (f: ReturnType<typeof cableFixture>) => {
    f.session.sim.body.impact(30, 'torso', { kind: 'blunt' });
    f.session.sim.body.impact(30, 'torso', { kind: 'blunt' });
    if (!f.session.sim.body.actionRefusal) {
      throw new Error('The blows did not knock the player out');
    }
  };
  const wake = (f: ReturnType<typeof cableFixture>, frames: (count: number) => void) => {
    for (let frame = 0; f.session.sim.body.actionRefusal && frame < 20_000; frame++) {
      frames(1);
    }
    if (f.session.sim.body.actionRefusal) {
      throw new Error('The player did not wake');
    }
  };

  it('lets go of a pour when knocked out, pouring no more until a new press, and replays', async () => {
    const setup = pourFixture();
    const side = offSide(setup.session.character);
    setup.holdCan(undefined, side);
    const start = setup.snapshot();
    const recorder = new InputReplayRecorder(start);
    const live = pourRouter({ coilHand: side, restore: structuredClone(start), recorder });
    let ran = 0;
    const frames = (count: number) => {
      ran += count;
      live.frames(count);
    };
    const poured = () => volumeOf(live.f.session.inventory.hands[side]!);
    frames(1);
    live.look(filler(live.f));
    frames(1);
    const full = poured();
    live.command('down');
    frames(60);
    const struck = poured();
    expect(struck).toBeLessThan(full);
    expect(live.f.session.queue.busy).toBe(true);
    const knockedOutAt = ran;
    knockOut(live.f);
    wake(live.f, frames);
    frames(120);
    expect(poured()).toBe(struck);
    expect(live.f.session.queue.busy).toBe(false);
    live.command('up');
    // The fall leaves the body prone, under the filler: stand and aim again.
    for (const toggle of ['player.prone-toggle', 'player.crouch-toggle'] as const) {
      live.router.requestStanceAction(toggle);
      frames(300);
    }
    expect(live.f.session.stance).toBe('standing');
    live.look(filler(live.f));
    frames(2);
    live.command('down');
    frames(60);
    expect(poured()).toBeLessThan(struck);
    live.command('up');
    frames(2);

    const again = pourRouter({ restore: structuredClone(start), replay: recorder.copyInputs() });
    for (let frame = 0; !again.player!.finished && frame < ran * 2; frame++) {
      if (frame === knockedOutAt) {
        knockOut(again.f);
      }
      again.frames(1);
    }
    expect(again.player!.finished).toBe(true);
    expect(await replayStateFingerprint(again.f.snapshot())).toBe(await replayStateFingerprint(live.f.snapshot()));
  });

  it('lets go of a plug when knocked out, plugging nothing until a new press', () => {
    const { f, target, look, command, frames } = cableRouter();
    const aim = () =>
      look([0, 1, 2].map((axis) => target.pos[axis]! + target.size[axis]! / 2) as [number, number, number]);
    command('down');
    frames(1);
    expect(f.session.queue.jobs.length).toBe(1);
    knockOut(f);
    wake(f, frames);
    frames(PlugFrames);
    expect(f.session.entities.leadPiece()).toBeUndefined();
    command('up');
    frames(2);
    // The fall leaves the eye low, so aim again.
    aim();
    frames(1);
    command('down');
    frames(PlugFrames);
    expect(f.session.entities.leadPiece()).toBeDefined();
  });
});
