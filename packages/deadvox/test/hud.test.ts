// @vitest-environment happy-dom

import { BindingRegistry } from '@skelly/engine/input';
import { SKILL_LEVEL_MAX } from '@skelly/engine/internal/core/skillLevels.ts';
import { HandlingQueue, Inventory, Quickbar } from '@skelly/engine/inventory';
import { Character } from '@skelly/engine/sim';
import { decimalText, fillText } from '@skelly/engine/text';
import {
  handlingViewModel,
  quickbarKey,
  quickbarViewModel,
  type TimedActionPresentation,
  timedActionHandlingPresentation,
} from '@skelly/presentation/internal/ui/hud.ts';
import { render } from 'lit-html';
import { describe, expect, it } from 'vitest';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { baseRegistry, baseScreenText } from './baseRegistry.ts';

const registry = baseRegistry();
const handlingText = baseScreenText().handling;
const keys = new BindingRegistry(INPUT_BINDINGS);

/** A cupboard next to a player in a hoodie, for testing furniture and pocket locations. */
const kitchen = () => {
  const inv = new Inventory(registry);
  const hoodie = inv.create('hoodie');
  inv.worn.torso = hoodie;
  const cupboard = inv.furnish({ type: 'kitchen_cupboard', pos: [0, 0, 0], size: [2, 2, 1], facing: 'n' }, [
    { type: 'canned_beans', count: 1, condition: 1 },
  ])!;
  const [beans] = cupboard.pockets![0]!.map((p) => p.item);
  return { inv, hoodie, cupboard, beans: beans! };
};

describe('quickbarViewModel', () => {
  it('shows only the key and empty label in an empty slot', () => {
    const vm = quickbarViewModel(new Quickbar(), new Inventory(registry), keys);
    expect(vm.slots).toHaveLength(new Quickbar().slots.length);
    expect(vm.slots[0]).toMatchObject({ key: keys.label('quickbar.use.1'), filled: false, where: '' });
    expect(vm.slots[0]?.name).not.toBe('');
  });

  it('shows an item in a hand', () => {
    const inv = new Inventory(registry);
    const flashlight = inv.create('flashlight');
    expect(inv.add(flashlight, { kind: 'hand', side: 'right' })).toBe(true);
    const bar = new Quickbar();
    bar.assign(0, flashlight);
    const vm = quickbarViewModel(bar, inv, keys);
    expect(vm.slots[0]).toMatchObject({
      key: keys.label('quickbar.use.1'),
      filled: true,
      name: inv.name(flashlight),
    });
    expect(vm.slots[0]?.where).not.toBe('');
  });

  it('shows a worn item as worn', () => {
    const inv = new Inventory(registry);
    const hoodie = inv.create('hoodie');
    inv.worn.torso = hoodie;
    const bar = new Quickbar();
    bar.assign(1, hoodie);
    const vm = quickbarViewModel(bar, inv, keys);
    expect(vm.slots[1]).toMatchObject({ key: keys.label('quickbar.use.2') });
    expect(vm.slots[1]?.where).not.toBe('');
  });

  it('shows an item in a pocket, with the owner and the handling time', () => {
    const bar = new Quickbar();
    const character = new Character(registry);
    const skilled = new Inventory(registry, undefined, undefined, character);
    const owner = skilled.create('hoodie');
    expect(skilled.add(owner, { kind: 'worn' })).toBe(true);
    const item = skilled.create('matches');
    expect(skilled.add(item, { kind: 'pocket', owner, pocket: 0 })).toBe(true);
    bar.assign(2, item);
    const before = quickbarKey(bar, skilled, keys);
    character.awardPractice('inventory_management', Number.MAX_SAFE_INTEGER);
    expect(character.skills.inventory_management).toBe(SKILL_LEVEL_MAX);
    expect(skilled.scaleHandlingTime(1)).not.toBe(1);
    const expected = skilled.handlingTime(item, skilled.locate(item)!, { kind: 'hand', side: 'left' });
    expect(quickbarViewModel(bar, skilled, keys).slots[2]?.where).toBe(
      fillText(baseScreenText().quickbar.pocket, {
        container: skilled.name(owner).toLowerCase(),
        secs: decimalText(expected),
      }),
    );
    expect(quickbarKey(bar, skilled, keys)).not.toBe(before);
  });

  it('renders an item left in furniture as an empty slot', () => {
    const { inv, hoodie, cupboard } = kitchen();
    const matches = inv.create('matches');
    inv.add(matches, { kind: 'pocket', owner: hoodie, pocket: 0 });
    const bar = new Quickbar();
    bar.assign(3, matches);
    inv.entities.markSearched(cupboard);
    expect(inv.move(matches, { kind: 'furniture', entity: cupboard, pocket: 0 }).ok).toBe(true);
    const vm = quickbarViewModel(bar, inv, keys);
    expect(vm.slots[3]).toMatchObject({ filled: false, where: '' });
  });

  it('renders a consumed binding as an empty slot', () => {
    const inv = new Inventory(registry);
    const rag = inv.create('rag');
    inv.add(rag, { kind: 'hand', side: 'right' });
    const bar = new Quickbar();
    bar.assign(4, rag);
    inv.consume(rag);
    const vm = quickbarViewModel(bar, inv, keys);
    expect(vm.slots[4]).toMatchObject({ filled: false, where: '' });
  });

  it('shows the count when there is more than one', () => {
    const stock = {
      id: 'fixture_hud_stock',
      name: 'Fixture stock',
      category: 'material' as const,
      size: [1, 1] as [number, number],
      weight: 1,
      workInProgress: false,
      stack: 3,
    };
    const inv = new Inventory({ ...registry, items: new Map([...registry.items, [stock.id, stock]]) });
    const beans = inv.create(stock.id, stock.stack);
    expect(inv.add(beans, { kind: 'hand', side: 'right' })).toBe(true);
    const bar = new Quickbar();
    bar.assign(0, beans);
    const vm = quickbarViewModel(bar, inv, keys);
    expect(vm.slots[0]?.name).toContain(String(beans.count));
  });
});

describe('quickbarKey', () => {
  it('is unchanged when nothing about the inventory or the slots changed', () => {
    const inv = new Inventory(registry);
    const flashlight = inv.create('flashlight');
    expect(inv.add(flashlight, { kind: 'hand', side: 'right' })).toBe(true);
    const bar = new Quickbar();
    bar.assign(0, flashlight);
    expect(quickbarKey(bar, inv, keys)).toBe(quickbarKey(bar, inv, keys));
  });

  it('changes when a slot is assigned a different item', () => {
    const inv = new Inventory(registry);
    const flashlight = inv.create('flashlight');
    const rag = inv.create('rag');
    inv.add(flashlight, { kind: 'hand', side: 'right' });
    inv.add(rag, { kind: 'hand', side: 'left' });
    const bar = new Quickbar();
    bar.assign(0, flashlight);
    const before = quickbarKey(bar, inv, keys);
    bar.assign(0, rag);
    expect(quickbarKey(bar, inv, keys)).not.toBe(before);
  });

  it('changes when an inventory mutation changes its version', () => {
    const inv = new Inventory(registry);
    const bar = new Quickbar();
    const before = quickbarKey(bar, inv, keys);
    expect(inv.add(inv.create('rag'), { kind: 'hand', side: 'right' })).toBe(true);
    expect(quickbarKey(bar, inv, keys)).not.toBe(before);
  });
});

describe('handlingViewModel', () => {
  const queueForTest = (inventory: Inventory) => {
    const queue = new HandlingQueue(inventory);
    queue.registerAction('test.noop', () => undefined);
    return queue;
  };
  it('is invisible when the queue is empty', () => {
    const inv = new Inventory(registry);
    const queue = new HandlingQueue(inv);
    expect(handlingViewModel(queue, handlingText).visible).toBe(false);
  });

  it('shows throw charge and the minimum-release point on the handling meter', () => {
    const chargeSimSeconds = 2;
    const minimumHoldSimSeconds = 1;
    for (const elapsedSimSeconds of [0, chargeSimSeconds / 2, chargeSimSeconds * 2]) {
      const vm = handlingViewModel(
        { jobs: [], throwCharge: { elapsedSimSeconds, chargeSimSeconds, minimumHoldSimSeconds } },
        handlingText,
      );

      expect(vm.visible).toBe(true);
      expect(vm.label).toBe(handlingText.throwForce);
      expect(vm.percent).toBe(Math.round((Math.min(chargeSimSeconds, elapsedSimSeconds) / chargeSimSeconds) * 100));
      expect(vm.minimumPercent).toBe(Math.round((minimumHoldSimSeconds / chargeSimSeconds) * 100));
    }
  });

  it("names a cast's preparation, then its readiness, from content, without the throw's release mark", () => {
    const spell = 'Fixture spell';
    const preparing = handlingViewModel({ jobs: [], castCharge: { spell, progress: 0.5, ready: false } }, handlingText);
    const ready = handlingViewModel({ jobs: [], castCharge: { spell, progress: 1, ready: true } }, handlingText);

    expect(preparing.label).toBe(fillText(handlingText.castPreparing, { spell: spell.toLowerCase() }));
    expect(preparing.percent).toBe(50);
    expect(ready.label).toBe(fillText(handlingText.castReady, { spell: spell.toLowerCase() }));
    expect([preparing.minimumPercent, ready.minimumPercent]).toEqual([undefined, undefined]);
  });

  it('shows the current job label, elapsed and total time, and the progress percent', () => {
    const inv = new Inventory(registry);
    const queue = queueForTest(inv);
    const label = 'Search the cupboard';
    queue.enqueueAction('test.noop', label, 4);
    queue.tick(1);
    const vm = handlingViewModel(queue, handlingText);
    const job = queue.jobs[0]!;
    expect(vm.visible).toBe(true);
    expect(vm.label).toBe(label);
    expect(vm.simSecondsLabel.match(/[\d.]+/g)?.map(Number)).toEqual([job.elapsed, job.duration]);
    expect(vm.percent).toBe(Math.round((job.elapsed / job.duration) * 100));
  });

  it('shows the next job when there is one queued after the current one', () => {
    const inv = new Inventory(registry);
    const queue = queueForTest(inv);
    queue.enqueueAction('test.noop', 'Search the cupboard', 4);
    queue.enqueueAction('test.noop', 'Search the drawer', 2);
    const { next } = handlingViewModel(queue, handlingText);
    expect(next).toContain('Search the drawer');
  });

  it('projects each timed long job through one progress view and hides stopped jobs', () => {
    const jobs: readonly TimedActionPresentation[] = [
      {
        kind: 'forceDoor',
        label: 'Fixture action',
        elapsedSimSeconds: 3,
        durationSimSeconds: 8,
        stopped: false,
      },
      {
        kind: 'reading',
        label: 'Fixture action',
        elapsedGameSeconds: 2,
        durationGameSeconds: 10,
        stopped: false,
      },
      {
        kind: 'treatment',
        label: 'Fixture action',
        elapsedSimSeconds: 1,
        durationSimSeconds: 5,
        stopped: false,
      },
      { kind: 'cutCell', label: 'Fixture action', share: 0.3, stopped: false },
    ];
    const shareOf = (job: TimedActionPresentation): number => {
      if ('share' in job) {
        return job.share;
      }
      return 'elapsedGameSeconds' in job
        ? job.elapsedGameSeconds / job.durationGameSeconds
        : job.elapsedSimSeconds / job.durationSimSeconds;
    };

    for (const job of jobs) {
      const vm = handlingViewModel(timedActionHandlingPresentation(job, handlingText, keys), handlingText);
      expect(vm.visible).toBe(true);
      expect(vm.percent).toBe(Math.round(shareOf(job) * 100));
      const root = document.createElement('div');
      render(vm.cancelLabel, root);
      expect(root.querySelector('.keycap')?.textContent).toBe(keys.label('handling.stop'));
    }
    const stopped = { ...jobs[1]!, stopped: true };
    expect(handlingViewModel(timedActionHandlingPresentation(stopped, handlingText, keys), handlingText).visible).toBe(
      false,
    );
  });
  it('has no next-job text when nothing is queued after the current one', () => {
    const inv = new Inventory(registry);
    const queue = queueForTest(inv);
    queue.enqueueAction('test.noop', 'Search the cupboard', 4);
    expect(handlingViewModel(queue, handlingText).next).toBe('');
  });
});
