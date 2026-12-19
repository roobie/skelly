import type { Registry } from '@skelly/engine/content';
import { magazineSpec } from '@skelly/engine/internal/core/magazine.ts';
import type { StartDef, StartKitEntry } from '@skelly/engine/internal/core/schema/starts.ts';
import { defOf, firearmSlotIds, type Inventory, type Item } from '@skelly/engine/inventory';

export const fixtureReentry = (): StartDef['reentry'] => ({
  id: 'fixture_reentry',
  kit: [],
  wounds: [],
  skills: {},
  recipes: [],
  abilities: [],
  pools: [],
  blockedSpawnRadiusMetres: 5,
  spawnAttemptsPerFrame: 3,
});

export const fixtureStart = (kit: StartKitEntry[], site = 'testHouse'): StartDef => ({
  id: 'fixture_start',
  reentry: fixtureReentry(),
  site,
  kit,
  wounds: [],
  skills: {},
  recipes: [],
  abilities: [],
  pools: [],
});

/** A kitless fixture start that switches placed pieces on, as a look's start does; a found generator starts off. */
export const switchingStart = (
  pieces: readonly { readonly type: string; readonly pos: readonly number[] }[],
): StartDef => ({
  ...fixtureStart([]),
  switches: pieces.map(({ type, pos }) => ({ furniture: type, at: [pos[0]!, pos[1]!, pos[2]!], enabled: true })),
});

const backpack: StartKitEntry = { id: 'backpack', item: 'hiking_backpack', destination: { kind: 'worn' } };
const packed = (id: string, item: string, count = 1): StartKitEntry => ({
  id,
  item,
  count,
  destination: { kind: 'pocket', parent: 'backpack', pocket: 0 },
});

export const pumpStart = (): StartDef =>
  fixtureStart([
    backpack,
    { id: 'firearm', item: 'pump_shotgun', destination: { kind: 'hand', role: 'dominant' } },
    packed('box', 'shotshell_box'),
    packed('rounds', 'shell_12_gauge_00_buck', 20),
  ]);

export const grenadeStart = (): StartDef =>
  fixtureStart([
    backpack,
    { id: 'grenade', item: 'frag_grenade', destination: { kind: 'hand', role: 'dominant' } },
    packed('spare', 'frag_grenade'),
    packed('another', 'frag_grenade'),
  ]);

export const fitFixtureOptic = (inventory: Inventory, firearm: Item, type: string): void => {
  for (const [slot, child] of Object.entries(firearm.slots ?? {})) {
    const kind =
      child && inventory.registry.models.get(defOf(inventory.registry, child.type).model ?? '')?.gun?.attachment?.kind;
    if (kind === 'optic' || kind === 'iron-sight') {
      inventory.fitSlot(firearm, slot, undefined);
    }
  }
  for (const slot of firearmSlotIds(inventory.registry, defOf(inventory.registry, firearm.type))) {
    try {
      inventory.fitSlot(firearm, slot, inventory.create(type));
      return;
    } catch {
      // The ordinary fitter rejects incompatible stations without changing the parent.
    }
  }
  throw new Error('Fixture needs a certified optic station');
};

export const shortFirearmStart = (registry: Registry, site?: string): StartDef =>
  fixtureStart(
    [
      backpack,
      { id: 'firearm', item: 'pistol_service', destination: { kind: 'hand', role: 'dominant' } },
      {
        id: 'magazine',
        item: 'magazine_pistol_9',
        cartridges: Array.from(
          { length: magazineSpec(registry, 'magazine_pistol_9')!.capacity },
          () => 'cartridge_9x19',
        ),
        destination: { kind: 'slot', parent: 'firearm', slot: 'magazine' },
      },
      packed('rounds', 'cartridge_9x19', registry.items.get('cartridge_9x19')!.stack),
    ],
    site,
  );
