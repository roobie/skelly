import { BindingRegistry } from '@skelly/engine/input';
import type { DebugHooks } from '@skelly/presentation/debug';
import { KeyboardInput } from '@skelly/presentation/internal/presentation/inputBindings.ts';
import { NoToneMapping } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createDebugActions, dispatchDebugAction } from '../src/debug/index.ts';
import { LookControls } from '../src/debug/look.ts';
import { SpawnMenu, spawnMenuViewModel } from '../src/debug/spawnMenu.ts';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { buildFixtureRegistry as buildRegistry } from './economyFixtures.ts';
import { FakeMood } from './fakeMood.ts';
import { FakeShadows } from './fakeShadows.ts';
import { LOOK_FIXTURE, SUN_SHADOW_FIXTURE } from './lookFixture.ts';

const keyEvent = (code: string) => ({
  code,
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  repeat: false,
  isComposing: false,
  timeStamp: 0,
});

const { registry } = buildRegistry([
  {
    source: 'fixture.json',
    data: {
      models: [
        {
          id: 'flashlight_model',
          file: 'assets/models/flashlight_model.glb',
        },
      ],
      items: [
        {
          id: 'flashlight',
          name: 'Flashlight',
          category: 'tool',
          weight: 200,
          size: [1, 1],
          model: 'flashlight_model',
        },
        { id: 'rag', name: 'Rag', category: 'material', weight: 20, size: [1, 1] },
        { id: 'can_of_beans', name: 'Can of beans', category: 'food', weight: 400, size: [1, 1] },
      ],
    },
  },
]);

describe('spawnMenuViewModel', () => {
  it('never offers payload-less native work through search or an empty filter', () => {
    const fixture = buildRegistry([
      {
        source: 'work.json',
        data: {
          items: [
            {
              id: 'fixture_work',
              name: 'Work in progress',
              workInProgress: true,
              category: 'tool',
              weight: 0,
              size: [2, 2],
            },
            { id: 'rag', name: 'Rag', category: 'material', weight: 1, size: [1, 1] },
          ],
        },
      },
    ]).registry;
    expect(spawnMenuViewModel(fixture, '', '').items.map(({ id }) => id)).toEqual(['rag']);
    expect(spawnMenuViewModel(fixture, 'work', '').items).toEqual([]);
  });
  it('lists every item, category then name, with an empty filter', () => {
    const vm = spawnMenuViewModel(registry, '', '');
    expect(vm.items.map((i) => i.id)).toEqual(['can_of_beans', 'rag', 'flashlight']);
  });

  it('marks an item with a model in its meta text', () => {
    const vm = spawnMenuViewModel(registry, '', '');
    expect(vm.items.find((i) => i.id === 'flashlight')?.meta).toBe('tool, model');
    expect(vm.items.find((i) => i.id === 'rag')?.meta).toBe('material');
  });

  it('filters by every word of the filter, against name, id and category', () => {
    expect(spawnMenuViewModel(registry, 'can', '').items.map((i) => i.id)).toEqual(['can_of_beans']);
    expect(spawnMenuViewModel(registry, 'food beans', '').items.map((i) => i.id)).toEqual(['can_of_beans']);
    expect(spawnMenuViewModel(registry, 'tool', '').items.map((i) => i.id)).toEqual(['flashlight']);
  });

  it('matches nothing when a word matches no item', () => {
    expect(spawnMenuViewModel(registry, 'nonexistent', '').items).toEqual([]);
  });

  it('carries the filter and status through unchanged', () => {
    const status = 'a status the view model must not rewrite';
    const vm = spawnMenuViewModel(registry, 'rag', status);
    expect(vm.filter).toBe('rag');
    expect(vm.status).toBe(status);
  });

  it('leaves the search field empty when the G keydown opens the spawn menu', () => {
    const field = { value: 'g', focus: vi.fn(), blur: vi.fn() };
    const root = { hidden: true, querySelector: () => field } as unknown as HTMLElement;
    const bindings = new BindingRegistry(INPUT_BINDINGS);
    const menu = new SpawnMenu(
      registry,
      () => 'spawned',
      bindings,
      () => undefined,
    );
    menu.setRoot(root);
    const sim = {
      godMode: false,
      compression: { active: false, stop: () => undefined },
      emit: () => undefined,
      hurt: () => undefined,
    };
    const hooks = {
      sim,
      keyboard: { registry: bindings },
      reviewMap: { isOpen: () => false, toggle: () => undefined },
      compress: () => undefined,
      spectatorCamera: { enabled: () => false, toggle: () => undefined, teleport: () => undefined },
      thirdPerson: { enabled: () => false, toggle: () => undefined },
      perceptionLabels: { enabled: () => false, toggle: () => undefined },
      emitTestNoise: () => true,
    } as unknown as DebugHooks;
    const actions = createDebugActions({
      hooks,
      actorTypes: [],
      look: new LookControls(
        { toneMapping: NoToneMapping, toneMappingExposure: 1 },
        {
          linearColorsOn: false,
          setLinearColors: () => undefined,
          patternsOn: true,
          setPatterns: () => undefined,
          occlusionOn: true,
          setOcclusion: () => undefined,
        },
        new FakeMood(),
        {
          defaults: LOOK_FIXTURE,
          sunShadow: SUN_SHADOW_FIXTURE,
          weather: { fogginess: 0.2, cloudiness: 0, rain: 0 },
          shadows: new FakeShadows(),
          flashlight: { strength: 1 },
        },
      ),
      build: { on: false, toggle: () => undefined },
      spawnMenu: menu,
      toggleSpawn: () => menu.open(),
      driveSpike: {
        takeNearestCar: async () => undefined,
        cycleSurface: () => undefined,
        stepRampRun: () => undefined,
        cycleModel: () => undefined,
        toggleRecording: () => undefined,
        togglePerfRecording: () => undefined,
        perfState: 'off',
        replay: async () => undefined,
        saveLap: () => undefined,
        loadLap: async () => undefined,
        toggleWireframe: () => undefined,
        wireframe: true,
        toggleViewArc: () => undefined,
        viewArc: false,
        toggleLookAhead: () => undefined,
        lookAhead: false,
        toggleHeadingFirst: () => undefined,
        headingFirst: false,
        surface: 'voxels',
        rampRunCells: 4,
        model: 'arcade',
        car: undefined,
        lapState: 'no lap',
      },
      takeApartTarget: () => 'no piece under the crosshair',
      isNoclip: () => false,
      toggleNoclip: () => undefined,
      shamblerCount: () => 1,
      spawnShambler: () => undefined,
      spawnActor: () => undefined,
      isAimEnabled: () => true,
      toggleAim: () => undefined,
      isFrozen: () => false,
      toggleFrozen: () => undefined,
      isGameFrozen: () => false,
      toggleGameFrozen: () => undefined,
      impactLaser: { enabled: () => true, toggle: () => undefined },
      interactionRay: { enabled: () => false, toggle: () => undefined },
      shadowRedraws: {
        enabled: () => false,
        toggle: () => undefined,
        phase: () => undefined,
        cyclePhase: () => undefined,
      },
      exportInputReplay: () => undefined,
      restartInputReplay: () => undefined,
      chooseInputReplay: () => undefined,
      measureFixtureShadows: () => undefined,
    });

    expect(dispatchDebugAction(actions, 'debug.spawn-menu-toggle')).toBe(true);
    expect(menu.isOpen).toBe(true);
    expect(field.value).toBe('');
    expect(field.focus).toHaveBeenCalledOnce();
  });

  it('confirms with Enter while open and does not spawn when Enter is pressed after closing', () => {
    const field = { value: '', focus: vi.fn(), blur: vi.fn() };
    const root = { hidden: true, querySelector: () => field, querySelectorAll: () => [] } as unknown as HTMLElement;
    const spawn = vi.fn((id: string) => `${id} spawned`);
    const bindings = new BindingRegistry(INPUT_BINDINGS);
    const menu = new SpawnMenu(registry, spawn, bindings, () => undefined);
    menu.setRoot(root);
    const keyboard = new KeyboardInput(bindings);
    keyboard.context = () => ({ context: menu.isOpen ? 'spawn' : 'play', debug: true });
    const commands: string[] = [];
    keyboard.command = ({ action, phase }) => {
      if (phase === 'down') {
        commands.push(action);
        if (action === 'spawn.confirm') {
          menu.handleAction(action);
        }
      }
    };

    menu.open();
    const openMenuEnter = keyEvent('Enter');
    expect(keyboard.press(openMenuEnter)).toBe(true);
    keyboard.release(openMenuEnter);
    expect(spawn).toHaveBeenCalledWith(menu.viewModel.items[menu.viewModel.selectedIndex]?.id);
    expect(menu.isOpen).toBe(false);

    const previousCommandCount = commands.length;
    const closedMenuEnter = keyEvent('Enter');
    keyboard.press(closedMenuEnter);
    keyboard.release(closedMenuEnter);
    expect(commands.slice(previousCommandCount)).not.toContain('spawn.confirm');
    expect(spawn).toHaveBeenCalledOnce();
  });

  it('clamps semantic navigation, confirms a spawn, and dismisses without spawning', () => {
    const field = { value: '', focus: vi.fn(), blur: vi.fn() };
    const root = { hidden: true, querySelector: () => field, querySelectorAll: () => [] } as unknown as HTMLElement;
    const spawn = vi.fn((id: string) => `${id} spawned`);
    const menu = new SpawnMenu(registry, spawn, new BindingRegistry(INPUT_BINDINGS), () => undefined);
    menu.setRoot(root);
    menu.open();
    expect(menu.viewModel.selectedIndex).toBe(0);
    menu.handleAction('spawn.next');
    expect(menu.viewModel.selectedIndex).toBe(1);
    menu.handleAction('spawn.next');
    menu.handleAction('spawn.next');
    expect(menu.viewModel.selectedIndex).toBe(2);
    menu.handleAction('spawn.confirm');
    expect(spawn).toHaveBeenCalledWith('flashlight');
    expect(menu.isOpen).toBe(false);
    expect(field.blur).toHaveBeenCalledOnce();

    menu.open();
    menu.handleAction('spawn.dismiss');
    expect(menu.isOpen).toBe(false);
    expect(spawn).toHaveBeenCalledOnce();
  });
});
