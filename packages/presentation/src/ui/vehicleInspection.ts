import type { ReplayActionPayload } from '@skelly/engine/input';
import {
  type ConditionBand,
  claimed,
  conditionBand,
  type Inventory,
  type Item,
  pourTuning,
} from '@skelly/engine/inventory';
import { type ClockSettings, dominantSide, gameToSimSeconds, type ReachSnapshot } from '@skelly/engine/sim';
import { fillText } from '@skelly/engine/text';
import {
  copyVehicleWorkPlacement,
  type VehicleWorkPlacement,
  type VehicleWorkTarget,
  vehicleName,
  vehicleSiteName,
} from '@skelly/engine/vehicles';

export type VehicleWorkPayload = Extract<ReplayActionPayload, { kind: 'vehicle.work' }>;
type VehicleWorkKind = VehicleWorkPayload['work'];

export type LiquidPourPayload = Extract<ReplayActionPayload, { kind: 'liquid.pour' }>;

export interface VehicleServiceAction {
  readonly label: string;
  readonly durationSimSeconds: number;
  /** Names the exact vehicle, site and part instances the player selected. */
  readonly payload: VehicleWorkPayload | LiquidPourPayload;
  /** Why the core refuses the work now; a refused action stays listed so its reason can be read. */
  readonly refusal: string | undefined;
}

export interface TankPourAction extends VehicleServiceAction {
  readonly direction: 'pourIn' | 'drawOut';
  readonly payload: LiquidPourPayload;
}

interface VehicleInspectionSiteViewModel {
  readonly id: string;
  /** The fitted part: an ordinary item, so the screen shows its usual details. */
  readonly item: Item | undefined;
  readonly label: string;
  /** A serviceable site's content name, which tells paired parts apart while they are fitted. */
  readonly site: string | undefined;
  readonly condition: ConditionBand | undefined;
  readonly actions: readonly VehicleServiceAction[];
  /** An empty service site with nothing in reach to fit says so instead of listing no actions. */
  readonly noPart: string | undefined;
}

export interface VehicleInspectionViewModel {
  readonly vehicleId: number;
  readonly name: string;
  readonly sites: readonly VehicleInspectionSiteViewModel[];
}

export interface TankPourSource {
  readonly inventory: Pick<Inventory, 'registry' | 'name' | 'hands' | 'character' | 'planLiquidTransfer'>;
  /** The core admission for one pour; see `packages/engine/src/game/survival.ts`, `Survival.pourRefusal`. */
  readonly pourRefusal: (sourceUid: number, receiverUid: number) => string | undefined;
}

/** Pouring between a fitted tank and each vessel in hand that pours, the dominant hand's first. */
export const tankPourActions = ({ inventory, pourRefusal }: TankPourSource, tank: Item): TankPourAction[] => {
  if (!inventory.registry.items.get(tank.type)?.vessel) {
    return [];
  }
  const { vehicle: text, quickbar } = claimed(inventory.registry.ui, 'interface')!.screenText;
  const dominant = dominantSide(inventory.character);
  const cans = [dominant, dominant === 'left' ? ('right' as const) : ('left' as const)].flatMap((side) => {
    const can = inventory.hands[side];
    return can && inventory.registry.items.get(can.type)?.vessel?.pour ? [{ side, can }] : [];
  });
  return cans.flatMap(({ side, can }) => {
    // Two cans of a type share a name, so with one in each hand only the hand tells their choices apart.
    const item =
      cans.length > 1
        ? fillText(text.vesselInHand, {
            item: inventory.name(can),
            hand: side === 'right' ? quickbar.inRightHand : quickbar.inLeftHand,
          })
        : inventory.name(can);
    return (['pourIn', 'drawOut'] as const).map((direction): TankPourAction => {
      const [source, receiver] = direction === 'pourIn' ? [can, tank] : [tank, can];
      const plan = inventory.planLiquidTransfer(source.uid, receiver.uid);
      return {
        direction,
        label: fillText(text[direction], { item }),
        durationSimSeconds: plan.ok
          ? plan.volumeMicrolitres / pourTuning(inventory, source, receiver).microlitresPerSimSecond
          : 0,
        payload: { kind: 'liquid.pour', sourceUid: source.uid, receiverUid: receiver.uid },
        refusal: pourRefusal(source.uid, receiver.uid),
      };
    });
  });
};

export interface VehicleInspectionSource extends TankPourSource {
  readonly inventory: TankPourSource['inventory'] & Pick<Inventory, 'vehicles'>;
  readonly reach: Pick<ReachSnapshot, 'entries'>;
  /** Vehicle work counts game time, but the list shows the seconds it takes to play. */
  readonly clock: ClockSettings;
  /** The core admission for one selected operation; see `packages/engine/src/game/session.ts`, `vehicleWorkRefusal`. */
  readonly refusal: (
    kind: VehicleWorkKind,
    vehicleId: number,
    target: VehicleWorkTarget,
    itemUid: number,
  ) => string | undefined;
}

/**
 * The opened vehicle's parts and service sites, read from the live build, including vacant sites.
 * Install candidates are the loose parts in reach whose content mount matches the site.
 */
export const vehicleInspectionViewModel = (
  source: VehicleInspectionSource,
  vehicleId: number,
): VehicleInspectionViewModel | undefined => {
  const { inventory, reach, clock, refusal } = source;
  const vehicle = inventory.vehicles.get(vehicleId);
  if (!vehicle) {
    return undefined;
  }
  const name = vehicleName(inventory.registry, vehicle);
  const text = claimed(inventory.registry.ui, 'interface')!.screenText.vehicle;
  const action = (
    work: VehicleWorkKind,
    label: string,
    {
      fittingId,
      item,
      durationSimSeconds,
      placement,
    }: { fittingId: string; item: Item; durationSimSeconds: number; placement: VehicleWorkPlacement },
  ): VehicleServiceAction => ({
    label,
    durationSimSeconds,
    payload: {
      kind: 'vehicle.work',
      work,
      vehicleId,
      fittingId,
      itemUid: item.uid,
      ...copyVehicleWorkPlacement(placement),
    },
    refusal: refusal(work, vehicleId, { id: fittingId, ...copyVehicleWorkPlacement(placement) }, item.uid),
  });
  const sites: VehicleInspectionSiteViewModel[] = [];
  for (const site of vehicle.sites) {
    const fitted = vehicle.fittings.find(({ id }) => id === site.id)?.item;
    const { service } = site;
    // A serviceable site resting on a part is always a part-provided site, so it always has a name; see
    // `packages/engine/src/core/vehicleBlueprint.ts`, `vehicleSiteIssue`.
    const siteName = service && site.site ? vehicleSiteName(inventory.registry, site.site) : undefined;
    if (fitted) {
      sites.push({
        id: site.id,
        item: fitted,
        label: inventory.name(fitted),
        site: siteName,
        condition: conditionBand(inventory.registry, fitted.condition),
        actions: [
          ...tankPourActions(source, fitted),
          ...(service
            ? [
                action('remove', text.remove, {
                  fittingId: site.id,
                  placement: site,
                  item: fitted,
                  durationSimSeconds: gameToSimSeconds(clock, service.timeGameMinutes),
                }),
              ]
            : []),
        ],
        noPart: undefined,
      });
      continue;
    }
    // A factory-absent site without service rules can't be worked on, so it isn't listed.
    if (!(service && siteName)) {
      continue;
    }
    const candidates = reach.entries
      .map(({ item }) => item)
      .filter((item) => inventory.registry.items.get(item.type)?.vehicle?.mount === service.mount);
    sites.push({
      id: site.id,
      item: undefined,
      label: fillText(text.empty, { site: siteName }),
      site: undefined,
      condition: undefined,
      actions: candidates.map((item) =>
        action('install', fillText(text.install, { part: inventory.name(item) }), {
          fittingId: site.id,
          placement: site,
          item,
          durationSimSeconds: gameToSimSeconds(clock, service.timeGameMinutes),
        }),
      ),
      noPart: candidates.length === 0 ? text.noPart : undefined,
    });
  }
  // Sites the player can work on lead; the stable sort keeps the build's order within each group.
  const serviceable = new Set(vehicle.sites.filter(({ service }) => service).map(({ id }) => id));
  sites.sort((a, b) => Number(serviceable.has(b.id)) - Number(serviceable.has(a.id)));
  return { vehicleId, name, sites };
};
