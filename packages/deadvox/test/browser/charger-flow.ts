import type { Registry } from '@skelly/engine/content';
import { BindingRegistry, type ReplayActionPayload } from '@skelly/engine/input';
import { SAVE_SCHEMA_VERSION } from '@skelly/engine/internal/core/saveFormat.ts';
import { batteryEnergy, claimed, toHands } from '@skelly/engine/inventory';
import { decodeSave, encodeSave } from '@skelly/engine/save';
import { chargerPanel } from '@skelly/presentation/internal/ui/chargerPanel.ts';
import { InventoryScreen } from '@skelly/presentation/internal/ui/inventoryScreen.ts';
import { powerControlPanel } from '@skelly/presentation/internal/ui/powerControlPanel.ts';
import { fetchActorFigureFiles } from '@skelly/presentation/play';
import { contentLookup } from '@skelly/presentation/ui';
import { productAssets } from '../../src/product/assets.ts';
import { INPUT_BINDINGS } from '../../src/product/controls.ts';
import { createChargerSession } from '../fixtures/chargerSession.ts';

const queueMove = (
  session: ReturnType<typeof createChargerSession>['session'],
  payload: Extract<ReplayActionPayload, { kind: 'inventory.move' }>,
): string | undefined => {
  const item = session.inventory.itemByUid(payload.itemUid);
  const target = session.inventory.resolveTarget(payload.target);
  if (!(item && target)) {
    throw new Error('Missing charger handling target');
  }
  const plan = session.queue.enqueue(item, target, payload.count);
  return plan.ok ? undefined : plan.reason;
};

export const mountChargerFlow = async (base: Registry, root: HTMLElement) => {
  const { consumerSupply, charger } = claimed(base.ui, 'interface')!.screenText;
  const figures = await fetchActorFigureFiles(base, productAssets.figures);
  let runtime = createChargerSession(base, figures);
  let screen: InventoryScreen;
  const refusals: string[] = [];
  const version = {
    simulationHash: 'a'.repeat(64),
    schemaVersion: SAVE_SCHEMA_VERSION,
    generators: {
      worldgen: 'worldgen-v2',
      'bodyPlan.humanoid': 'humanoid-figure-v1',
      'bodyPlan.fused-mass': 'fused-mass-figure-v1',
    },
    contentPacks: [{ id: 'fixture', version: '1', canonicalHash: '0'.repeat(64) }],
  };
  const mount = () => {
    const { session } = runtime;
    const { inventory } = session;
    screen = new InventoryScreen(root, inventory, () => session.queue, {
      bindings: new BindingRegistry(INPUT_BINDINGS),
      reach: session.reach,
      feet: () => session.reach().feet,
      nearby: () => session.reach().piles,
      distance: () => 0,
      containers: () => session.reach().furniture,
      entityDistance: () => 0,
      vehicleDistance: () => 0,
      searching: () => false,
      notice: (reason) => refusals.push(reason),
      describe: () => [],
      workOptions: () => [],
      body: () => session.sim.body,
      character: () => session.character,
      needs: () => '',
      charger: (entity) => chargerPanel(entity, session.power, session.reach()),
      powerControl: (entity) => powerControlPanel(entity, session.power, inventory),
      chargerRevision: () => session.sim.time,
      dispatch: (payload) => {
        let reason: string | undefined;
        switch (payload.kind) {
          case 'power.set':
            reason = session.powerControl(payload.entityUid, payload.enabled);
            break;
          case 'charger.start':
            reason = session.chargerControl(payload.entityUid, 'start');
            break;
          case 'charger.stop':
            reason = session.chargerControl(payload.entityUid, 'stop');
            break;
          case 'inventory.move':
            reason = queueMove(session, payload);
            break;
          case 'inventory.to-hands': {
            const item = inventory.itemByUid(payload.itemUid);
            if (!item) {
              throw new Error('Missing collectible cell');
            }
            reason = toHands(inventory, session.queue, item, payload.feet);
            break;
          }
          default:
            throw new Error('Unexpected charger control');
        }
        if (reason) {
          refusals.push(reason);
        }
        screen.update();
        return reason;
      },
    });
    screen.open();
  };
  const cell = runtime.session.inventory.create(runtime.batteryType);
  cell.charges = 0;
  if (!runtime.session.inventory.add(cell, { kind: 'hand', side: 'right' })) {
    throw new Error('Missing cell supply');
  }
  mount();
  return {
    advance: (seconds: number) => {
      runtime.advance(seconds);
      screen.update();
    },
    blackout: (off: boolean) => {
      runtime.blackout(off);
      screen.update();
    },
    move: (direction: number) => runtime.move(direction),
    reload: async () => {
      const bytes = await encodeSave(runtime.snapshot(), {
        generation: 1,
        version,
        worldOptions: { blockSize: 0.5, startId: 'forest', site: 'forest', storeys: 1, density: 0.75 },
      });
      const saved = await decodeSave(bytes, {
        version,
        contentLookup: (...query) => contentLookup(runtime.registry, ...query),
      });
      screen.close();
      runtime = createChargerSession(base, figures, { restore: saved.snapshot });
      mount();
    },
    inspect: () => {
      const item = runtime.session.inventory.itemByUid(cell.uid)!;
      return {
        energy: batteryEnergy(runtime.registry, item),
        labels: { off: consumerSupply.off, running: charger.running },
        uid: item.uid,
        active: Boolean(runtime.entity!.charging),
        enabled: runtime.session.power!.control(runtime.entity!)!.enabled,
        supply: runtime.session.power!.control(runtime.entity!)!.supply,
        hands: Object.values(runtime.session.inventory.hands).map((held) => held?.uid),
        pos: [...runtime.session.body.pos],
        owned: runtime.entity!.pockets!.flat().map(({ item: owned }) => owned.uid),
        jobs: runtime.session.queue.jobs.length,
        refusals: [...refusals],
      };
    },
  };
};
