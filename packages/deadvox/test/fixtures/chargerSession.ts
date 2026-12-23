import type { ActorFigureFiles, FurnitureDef, Registry } from '@skelly/engine/content';
import { chargerCells } from '@skelly/engine/inventory';
import type { SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { CHUNK, Chunk, makeScale, type Vec3, World } from '@skelly/engine/world';

type Session = ReturnType<typeof createSession>;

/**
 * The charger stands furnished and empty; with `foundCell` it arrives with its column instead, holding a cell authored
 * charging, as a generated building's would.
 */
const furnishCharger = (session: Session, charger: FurnitureDef, at: Vec3, foundCell: string | undefined) => {
  const spec = { type: charger.id, pos: at, size: charger.size, facing: 'n' as const };
  if (foundCell === undefined) {
    session.inventory.furnishSpawn({ spec, loot: [] });
    return;
  }
  const arrival = [
    { spec, loot: [{ type: foundCell, count: 1, condition: 1, charge: 0.25, charging: true as const }] },
  ];
  session.onColumn(0, 0, {
    furnitureIn: (cx, cz) => (cx === 0 && cz === 0 ? arrival : []),
    lootPointsIn: () => [],
    supplySourcesIn: () => [],
    actorsIn: () => [],
  });
};

interface ChargerSessionOptions {
  /** Continues a save instead of furnishing the fixture. */
  readonly restore?: Readonly<SaveSnapshot>;
  /** What the plant produces. */
  readonly outputWatts?: number;
  /** Whether the charger has been opened already; an unopened one is the world's to open. */
  readonly searched?: boolean;
  /** Whether the charger arrives with a column, holding a cell authored charging. */
  readonly found?: boolean;
  /** Where the charger stands, in blocks; the player starts at the origin, so the default is within reach. */
  readonly at?: Vec3;
  /** Whether a loaded cell stands over the controls, as a tall cell would: its look fills the housing above the deck. */
  readonly tallCell?: boolean;
  /** What the supply generator starts holding. */
  readonly fuelLitres?: number;
}

/** The charger's stock look with its loaded step drawn as a block standing over the whole deck, within its housing. */
const withTallCell = (charger: FurnitureDef): FurnitureDef => {
  const look = charger.stockAppearance!;
  const last = look.steps.length - 1;
  return {
    ...charger,
    stockAppearance: {
      ...look,
      steps: look.steps.map((step, index) =>
        index === last
          ? { ...step, shape: [...step.shape!, { position: [0, 0.1, 0], size: [1, 0.9, 1], color: '#2b5fa8' }] }
          : step,
      ),
    },
  };
};

/** A floor of one block's thickness under the four chunks around the origin. */
const plankFloor = (block: number): World => {
  const world = new World();
  for (const cx of [-1, 0]) {
    for (const cz of [-1, 0]) {
      const chunk = new Chunk(cx, 0, cz);
      for (let x = 0; x < CHUNK; x += 1) {
        for (let z = 0; z < CHUNK; z += 1) {
          chunk.set(x, 0, z, block);
        }
      }
      world.addChunk(chunk);
    }
  }
  return world;
};

// The figure files come in from the caller, because this fixture also runs in the browser, which reads them by fetch.
export const createChargerSession = (
  base: Registry,
  actorFigureFiles: ActorFigureFiles,
  {
    restore,
    outputWatts = 100,
    searched = true,
    found = false,
    at = [1, 1, 0],
    tallCell = false,
    fuelLitres = 10,
  }: ChargerSessionOptions = {},
) => {
  const real = [...base.furniture.values()].find((entry) => entry.charger)!;
  const charger = tallCell ? withTallCell(real) : real;
  const batteryType = chargerCells(charger)[0]!;
  const battery = base.items.get(batteryType)!;
  const registry: Registry = {
    ...base,
    items: new Map([
      ...base.items,
      [batteryType, { ...battery, consumable: { capacity: 1, rechargeable: { microjoulesPerCharge: 9_000_000_000 } } }],
    ]),
    powerDevices: new Map([
      ...base.powerDevices,
      [
        'test_charger_supply',
        { id: 'test_charger_supply', kind: 'generator', priority: 0, outputWatts, burnLitresPerGameHour: 1 },
      ],
      ['test_charger_load', { id: 'test_charger_load', kind: 'consumer', priority: 1, demandWatts: 100 }],
    ]),
    furniture: new Map([
      ...base.furniture,
      [
        'test_charger_supply',
        {
          ...charger,
          id: 'test_charger_supply',
          charger: undefined,
          power: { device: 'test_charger_supply', fuelLitres, enabled: fuelLitres > 0 },
        },
      ],
      [
        charger.id,
        {
          ...charger,
          breach: { minimumStrength: 0, durability: 1 },
          ruin: { debris: [] },
          power: { ...charger.power!, device: 'test_charger_load' },
        },
      ],
    ]),
  };
  let moving = 0;
  const solid = (_x: number, y: number) => y === 0;
  const world = plankFloor(registry.blockIds.get('planks')!);
  const session = createSession({
    registry,
    actorFigureFiles,
    ...(restore ? { restore } : {}),
    world,
    isSolid: solid,
    isOpaque: solid,
    scale: makeScale(0.5),
    seed: 17,
    start: 43_200,
    spawn: [0, 1, 0],
    ready: () => true,
    powerDevices: [
      { type: 'test_charger_supply', pos: [-2, 1, -1], grid: 'fixture' },
      {
        type: charger.id,
        pos: at,
        grid: 'fixture',
        entitySpec: { type: charger.id, pos: at, size: charger.size, facing: 'n' },
      },
    ],
    controls: {
      active: () => true,
      intent: () => ({ ...IDLE, forward: moving }),
      yaw: () => 0,
      pitch: () => 0,
      walking: () => true,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  session.sim.paused = false;
  if (!restore) {
    session.entities.add({ type: 'test_charger_supply', pos: [-2, 1, -1], size: [1, 1, 1], facing: 'n' });
    furnishCharger(session, charger, at, found ? batteryType : undefined);
  }
  const supply = [...session.entities.records].find((entry) => entry.type === 'test_charger_supply')!;
  const entity = [...session.entities.records].find((entry) => entry.type === charger.id);
  if (entity && !restore && searched) {
    session.entities.markSearched(entity);
  }
  return {
    session,
    entity,
    batteryType,
    registry,
    move: (value: number) => {
      moving = value;
    },
    advance: (seconds: number) => {
      for (let frame = 0; frame < Math.round(seconds * 60); frame += 1) {
        session.frame(1 / 60);
      }
    },
    blackout: (off: boolean) => {
      const refusal = session.powerControl(supply.uid, !off);
      if (refusal) {
        throw new Error(refusal);
      }
    },
    snapshot: () => session.snapshot({ worldId: 'charger-world', characterId: 'charger-player' }),
  };
};
