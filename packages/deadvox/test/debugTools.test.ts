// @vitest-environment happy-dom
import { BindingRegistry } from '@skelly/engine/input';
import { posedHumanoidRegionBoxes } from '@skelly/engine/internal/core/actorRegions.ts';
import { Inventory } from '@skelly/engine/inventory';
import { actorPoseInputFor, mountedOptic, opticViewSettings } from '@skelly/engine/pose';
import { BlockEntities, makeScale, stepBody, type Vec3 } from '@skelly/engine/world';
import { Window } from 'happy-dom';
import { render } from 'lit-html';
import { afterAll, describe, expect, it } from 'vitest';
import { actionButton, copyTextOrSelect, createDebugActions, formatMeleeResult } from '../src/debug/index.ts';
import { stepNoclip } from '../src/debug/noclip.ts';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { dayStateAtHour } from './dayPhaseFixture.ts';
import { fitFixtureOptic } from './fixtures/debugStarts.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { FISTS_MELEE } from './fixtures/unarmed.ts';
import { createPlayerBody, PLAYER, physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

const content = startupContent();
const { registry } = content;
const SCALE = makeScale(0.5);
const FLOOR = (_x: number, y: number) => y === 0;
const INTENT = { forward: 1, right: 0, jump: false, sprint: false, walk: false };
const IDLE = { forward: 0, right: 0, jump: false, sprint: false, walk: false };
const RISE = { ...IDLE, jump: true };

const fly = (
  body: ReturnType<typeof createPlayerBody>,
  intent: typeof IDLE | typeof INTENT | typeof RISE,
  descend = false,
) => stepNoclip({ body, scale: SCALE, yaw: -Math.PI / 2, pitch: 0, intent, descend, dt: 1 / 60 }, PLAYER);

const makeDoorWorld = () => {
  const entities = new BlockEntities(registry);
  const door = entities.add({ type: 'wood_door', pos: [4, 1, 0], size: [2, 4, 1], facing: 'n' })!;
  const wall = (x: number, y: number) => x === 2 && y >= 1 && y <= 4;
  const solid = (x: number, y: number, z: number) => y === 0 || wall(x, y) || entities.isSolid(x, y, z);
  return { door, entities, solid, wall };
};

const playerEye: Vec3 = [0, (SCALE.blockSize + PLAYER.eye) / SCALE.blockSize, 0];
const copyDom = new Window();
const copyDocument = copyDom.document as unknown as Document;
const copyHost = (): HTMLElement => {
  copyDocument.body.replaceChildren();
  const host = copyDocument.createElement('div');
  const fallback = copyDocument.createElement('textarea');
  fallback.className = 'debug-copy-fallback';
  fallback.hidden = true;
  host.append(fallback);
  copyDocument.body.append(host);
  return host;
};
afterAll(() => copyDom.happyDOM.abort());

describe('debug control rows', () => {
  it('gives every action a label, description and live bound key or explicit no-key marker', () => {
    const bindings = new BindingRegistry(INPUT_BINDINGS);
    const toggle = { enabled: () => false, toggle: () => undefined };
    const driveSpike = {
      takeNearestCar: async () => undefined,
      cycleSurface: () => undefined,
      cycleModel: () => undefined,
      toggleRecording: () => undefined,
      togglePerfRecording: () => undefined,
      replay: async () => undefined,
      saveLap: () => undefined,
      loadLap: async () => undefined,
      toggleWireframe: () => undefined,
    };
    // Rendering the records needs no world: none of these callbacks are invoked.
    const actions = createDebugActions({
      hooks: {
        keyboard: { registry: bindings },
        reviewMap: { isOpen: () => false, toggle: () => undefined },
        spectatorCamera: toggle,
        thirdPerson: toggle,
        perceptionLabels: toggle,
        mannequin: { pose: { name: 'fixture pose' }, step: () => undefined, place: () => undefined },
      },
      impactLaser: toggle,
      interactionRay: toggle,
      shadowRedraws: toggle,
      actorTypes: [{ id: 'fixture_actor', name: 'Fixture actor' }],
      playPerf: { toggle: () => undefined, state: 'off' },
      driveSpike,
    } as unknown as Parameters<typeof createDebugActions>[0]);
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.some((action) => !bindings.binding(action.id))).toBe(true);
    const bound = actions.find((action) => bindings.binding(action.id))!;
    expect(bindings.rebind(bound.id, [{ code: 'F13' }])).toBeUndefined();
    const host = document.createElement('div');
    for (const action of actions) {
      render(actionButton({ ...action, state: '', value: '' }), host);
      const row = host.querySelector('[data-debug-row]')!;
      expect(row.querySelector('.debug-row-label')?.textContent?.trim()).toBeTruthy();
      const description = row.querySelector('.debug-row-description')!;
      expect(description.textContent?.trim()).toBeTruthy();
      expect(row.hasAttribute('title')).toBe(false);
      expect(row.getAttribute('aria-describedby')).toBe(description.id);
      expect(row.querySelector('.debug-row-key')?.textContent).toBe(
        bindings.binding(action.id) ? bindings.label(action.id) : 'no key',
      );
    }
  });

  it('puts a paired stepper value once between its buttons and preserves both handlers', () => {
    const calls: string[] = [];
    const view = { label: 'Fixture', description: 'Change the fixture.', state: '', value: 'fixture value' };
    const host = document.createElement('div');
    render(
      actionButton({
        ...view,
        id: 'fixture-minus',
        key: '',
        run: () => calls.push('minus'),
        increase: { id: 'fixture-plus', key: '', run: () => calls.push('plus') },
      }),
      host,
    );
    document.body.append(host);
    host.querySelector<HTMLElement>('.debug-row-label')!.click();
    expect(calls).toEqual([]);
    const control = host.querySelector('.debug-row-control')!;
    expect([...control.children].map((element) => element.tagName)).toEqual(['BUTTON', 'SPAN', 'BUTTON']);
    expect(control.querySelectorAll('.debug-row-value')).toHaveLength(1);
    expect(control.querySelector('.debug-row-value')?.textContent).toBe(view.value);
    expect(control.querySelector('.debug-row-value')?.hasAttribute('aria-live')).toBe(false);
    for (const button of control.querySelectorAll('button')) {
      button.click();
    }
    expect(calls).toEqual(['minus', 'plus']);
    host.remove();
  });
});

describe('debug snapshot result copying', () => {
  it('uses the Clipboard API when available', async () => {
    let copied = '';
    const host = copyHost();

    expect(
      await copyTextOrSelect(
        'measurement line',
        {
          writeText: (text) => {
            copied = text;
            return Promise.resolve();
          },
        },
        host,
      ),
    ).toBe(true);
    expect(copied).toBe('measurement line');
  });

  it('uses execCommand when the Clipboard API is unavailable', async () => {
    let command = '';
    let copied = '';
    Object.defineProperty(copyDocument, 'execCommand', {
      configurable: true,
      value: (name: string) => {
        command = name;
        copied = (copyDocument.activeElement as HTMLTextAreaElement).value;
        return true;
      },
    });
    const host = copyHost();

    expect(await copyTextOrSelect('measurement line', undefined, host)).toBe(true);
    expect(command).toBe('copy');
    expect(copied).toBe('measurement line');
    expect(host.querySelector<HTMLTextAreaElement>('textarea.debug-copy-fallback')?.hidden).toBe(true);
  });

  it('shows and selects a readonly textarea if Clipboard API and execCommand both fail without unlocking', async () => {
    let pointerLocked = true;
    Object.defineProperty(copyDocument, 'execCommand', { configurable: true, value: () => false });
    Object.defineProperty(copyDocument, 'exitPointerLock', {
      configurable: true,
      value: () => {
        pointerLocked = false;
      },
    });
    const host = copyHost();

    expect(await copyTextOrSelect('measurement line', undefined, host)).toBe(false);
    const fallback = host.querySelector('textarea.debug-copy-fallback') as HTMLTextAreaElement;
    expect(fallback).not.toBeNull();
    expect(fallback.readOnly).toBe(true);
    expect(fallback.value).toBe('measurement line');
    expect(copyDocument.activeElement).toBe(fallback);
    expect([fallback.selectionStart, fallback.selectionEnd]).toEqual([0, 'measurement line'.length]);
    expect(pointerLocked).toBe(true);
  });
});

describe('debug starting equipment', () => {
  it('formats actual melee hit outcomes for the debug panel', () => {
    expect(
      formatMeleeResult({
        id: 1,
        region: 'head',
        damage: 15,
        healthBefore: 15,
        healthAfter: 0,
        outcome: 'decapitated',
      }),
    ).toBe('head 15 damage (15→0) · decapitated');
    expect(
      formatMeleeResult({
        id: 2,
        region: 'torso',
        damage: 15,
        healthBefore: 15,
        healthAfter: 0,
        outcome: 'incapacitated',
      }),
    ).toBe('torso 15 damage (15→0) · incapacitated');
    expect(formatMeleeResult({ damage: 0, outcome: 'nothing' })).toBe('nothing · no region hit');
  });
  it('a baseball bat swings with its damage, reach, and 10 N·s impulse', () => {
    const weaponDef = registry.items.get('baseball_bat')!.weapon!.melee!;
    const weapon = { ...weaponDef, cooldown: weaponDef.cooldownSimSeconds };
    expect(weapon).toMatchObject({ damage: 15, reach: 0.8, impulse: 10 });
    let launchImpulse: number | undefined;
    const figures = stackActorFigureFiles(registry);
    const system = new ActorSystem({
      player: () => ({
        pos: [0, playerEye[1] - PLAYER.eye / SCALE.blockSize, 0],
        facing: [1, 0, 0],
        movement: 'still',
        lit: false,
        lightSeenFrom: 40,
        eyeHeightMetres: 1.3,
        chestHeightMetres: FIXTURE_CHEST_METRES,
      }),
      isSolid: FLOOR,
      isOpaque: FLOOR,
      dayPhase: () => dayStateAtHour(12),
      blockSize: SCALE.blockSize,
      physics: physicsFor(SCALE),
      tuning: TEST_SENSE_TUNING,
      actorFigureFiles: figures,
      hurtPlayer: () => undefined,
      onSever: (_id, _actor, _part, hit) => {
        launchImpulse = hit.impulse;
      },
    });
    const shambler = {
      ...registry.actors.get('shambler')!,
      dismember: { chance: 0, headOnKillChance: 1 },
    };
    const id = system.add(shambler, [1.85 / SCALE.blockSize, 1, 0], [-1, 0, 0]);
    const actor = system.store.get(id)!;
    actor.figureSeed = 1;
    actor.regions.head = weapon.damage;
    const boxes = posedHumanoidRegionBoxes(
      actorPoseInputFor(actor, id, { blockSize: SCALE.blockSize, actorFigureFiles: figures }),
    ).head;
    const target = boxes
      .map((box) => box.voxelCentroid)
      .find((candidate) => {
        const direction = candidate.map((value, axis) => value - playerEye[axis]!) as Vec3;
        const length = Math.hypot(...direction);
        const ray = direction.map((value) => value / length) as Vec3;
        return system.aimAt(playerEye, ray, weapon)?.region === 'head';
      })!;
    const direction = target.map((value, axis) => value - playerEye[axis]!) as Vec3;
    const length = Math.hypot(...direction);
    const ray = direction.map((value) => value / length) as Vec3;
    expect(system.swing(playerEye, ray, FISTS_MELEE)).toBeUndefined();
    expect(system.swing(playerEye, ray, weapon)).toBe(id);
    expect(actor.regions.head).toBe(0);
    expect(launchImpulse).toBeCloseTo(10 * shambler.severedImpulseScale);
  });

  it('previews every supported optic through certified loadout fitting with a usable reticle', () => {
    const optics = [...registry.items.values()].filter((item) => {
      const model = item.model ? registry.models.get(item.model) : undefined;
      return model && opticViewSettings(item, model);
    });
    expect(optics.length).toBeGreaterThan(0);
    for (const optic of optics) {
      let previewed = false;
      const hosts = [...registry.items.values()].filter((item) => item.firearm);
      for (const host of hosts) {
        const inventory = new Inventory(registry);
        const firearm = inventory.create(host.id);
        try {
          fitFixtureOptic(inventory, firearm, optic.id);
        } catch {
          continue;
        }
        const fitted = mountedOptic(registry, firearm);
        expect(fitted?.item.id).toBe(optic.id);
        expect(opticViewSettings(fitted!.item, fitted!.model)?.reticle?.primitives.length).toBeGreaterThan(0);
        previewed = true;
        break;
      }
      expect(previewed, optic.id).toBe(true);
    }
  });
});

describe('debug god mode and noclip', () => {
  it('noclip passes through a solid wall and closed real wood door and stays aloft without ground', () => {
    const { door, entities, solid } = makeDoorWorld();
    expect(door.open).toBe(false);
    expect(solid(2, 1, 0)).toBe(true);
    expect(entities.isSolid(4, 1, 0)).toBe(true);
    const body = createPlayerBody(SCALE, 0, 1, 0.5);
    for (let frame = 0; frame < 5 * 60; frame++) {
      fly(body, INTENT);
    }
    expect(body.pos[0]).toBeGreaterThan(6);
    expect(body.pos[1]).toBe(1);

    const airborne = createPlayerBody(SCALE, 10, 20, 10);
    for (let frame = 0; frame < 5 * 60; frame++) {
      fly(airborne, IDLE);
    }
    expect(airborne.pos[1]).toBe(20);
    expect(airborne.vel).toEqual([0, 0, 0]);

    const lift = createPlayerBody(SCALE, 10, 10, 10);
    for (let frame = 0; frame < 60; frame++) {
      fly(lift, RISE);
    }
    expect(lift.pos[1]).toBeGreaterThan(10);
    for (let frame = 0; frame < 60; frame++) {
      fly(lift, IDLE, true);
    }
    expect(lift.pos[1]).toBeCloseTo(10, 6);
  });

  it('normal physics blocks the same wall/door moves and restores falling without crashing inside a door', () => {
    const { door, solid, wall } = makeDoorWorld();
    expect(door.open).toBe(false);
    const wallBody = createPlayerBody(SCALE, 0, 1, 0.5);
    wallBody.onGround = true;
    for (let frame = 0; frame < 5 * 60; frame++) {
      wallBody.vel[0] = 4.3 / SCALE.blockSize;
      stepBody(wallBody, 1 / 60, solid, physicsFor(SCALE));
    }
    expect(wall(2, 1)).toBe(true);
    expect(wallBody.pos[0] + wallBody.halfWidth).toBeLessThanOrEqual(2.001);

    const doorBody = createPlayerBody(SCALE, 3, 1, 0.5);
    doorBody.onGround = true;
    for (let frame = 0; frame < 5 * 60; frame++) {
      doorBody.vel[0] = 4.3 / SCALE.blockSize;
      stepBody(doorBody, 1 / 60, solid, physicsFor(SCALE));
    }
    expect(doorBody.pos[0] + doorBody.halfWidth).toBeLessThanOrEqual(4.001);

    const falling = createPlayerBody(SCALE, 10, 20, 10);
    for (let frame = 0; frame < 5 * 60; frame++) {
      stepBody(falling, 1 / 60, () => false, physicsFor(SCALE));
    }
    expect(falling.pos[1]).toBeLessThan(20);

    const embedded = createPlayerBody(SCALE, 5, 1, 0.5);
    embedded.onGround = false;
    expect(() => stepBody(embedded, 1 / 60, solid, physicsFor(SCALE))).not.toThrow();
  });
});
