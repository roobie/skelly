import type { ReplayActionPayload } from '@skelly/engine/input';
import {
  type ConditionBand,
  claimed,
  conditionBand,
  type Inventory,
  type Item,
  pourTuning,
} from '@skelly/engine/inventory';
import type { Session } from '@skelly/engine/session';
import {
  type ClockSettings,
  dominantSide,
  gameSeconds,
  gameToSimSeconds,
  type ReachSnapshot,
} from '@skelly/engine/sim';
import { coreLabel, coreMessage, fillText, refusalText } from '@skelly/engine/text';
import {
  copyVehicleWorkPlacement,
  type VehicleInstance,
  type VehicleWorkPlacement,
  vehicleName,
  vehicleSiteName,
} from '@skelly/engine/vehicles';

export type VehicleWorkPayload = Extract<ReplayActionPayload, { kind: 'craft.service-part' }>;
/** Continues or cancels the job the vehicle holds. */
export type VehicleJobPayload = Extract<ReplayActionPayload, { kind: 'inventory.work' }>;

export type LiquidPourPayload = Extract<ReplayActionPayload, { kind: 'liquid.pour' }>;

export interface VehicleServiceAction {
  readonly label: string;
  /** Absent where the action takes no time. */
  readonly durationSimSeconds?: number;
  /** Names the exact vehicle, site and part instances the player selected. */
  readonly payload: VehicleWorkPayload | VehicleJobPayload | LiquidPourPayload;
  /** What the service action does, which its button is found by; a pour has none. */
  readonly work?: 'install' | 'remove' | 'continue' | 'cancel';
  /** The part a service action moves. */
  readonly itemUid?: number;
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
  /** How far the job held at this site has got, in the seconds it takes to play. */
  readonly progress?: { readonly doneSimSeconds: number; readonly totalSimSeconds: number };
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
  /** The command owner of part jobs, which judges each action. */
  readonly crafting: Pick<Session['crafting'], 'previewPartService' | 'previewVehicleWork' | 'options'>;
}

/** The job a vehicle holds: its site, its progress and the Continue and Cancel that are all it offers. */
const heldJob = ({ inventory, clock, crafting }: VehicleInspectionSource, vehicleId: number) => {
  const item = inventory.vehicles.get(vehicleId)?.work;
  const job = item?.work;
  if (!(item && job?.kind === 'partService' && job.site.kind === 'vehicle')) {
    return;
  }
  const work = crafting.previewVehicleWork(vehicleId)!;
  const text = claimed(inventory.registry.ui, 'interface')!.screenText.vehicle;
  const played = (seconds: number) => gameToSimSeconds(clock, gameSeconds(seconds));
  const apart = crafting.options(item.uid).find(({ operation }) => operation === 'apart')!.plan;
  const actions: VehicleServiceAction[] = [
    {
      label: coreLabel(inventory.registry, 'continueWork', { item: work.name.toLowerCase() }),
      durationSimSeconds: played(Math.max(0, work.durationGameSeconds - work.elapsedGameSeconds)),
      payload: { kind: 'inventory.work', itemUid: item.uid, operation: 'continue' },
      work: 'continue',
      refusal: work.refusal === undefined ? undefined : refusalText(work.refusal),
    },
    {
      label: text.cancel,
      payload: { kind: 'inventory.work', itemUid: item.uid, operation: 'apart' },
      work: 'cancel',
      refusal: apart.ok ? undefined : apart.reason,
    },
  ];
  return {
    siteId: job.site.target.id,
    actions,
    progress: {
      doneSimSeconds: played(work.elapsedGameSeconds),
      totalSimSeconds: played(work.durationGameSeconds),
    },
  };
};

/** A fit or a removal at a site, sent as its part job and judged as the command would be. */
const serviceAction = (
  { inventory, crafting }: VehicleInspectionSource,
  vehicleId: number,
  work: 'install' | 'remove',
  {
    label,
    fittingId,
    item,
    durationSimSeconds,
    placement,
  }: {
    label: string;
    fittingId: string;
    item: Item;
    durationSimSeconds: number;
    placement: VehicleWorkPlacement;
  },
): VehicleServiceAction => {
  const target = {
    kind: 'vehicle' as const,
    vehicleId,
    site: { id: fittingId, ...copyVehicleWorkPlacement(placement) },
  };
  const payload: VehicleWorkPayload =
    work === 'install'
      ? { kind: 'craft.service-part', target, operation: 'fit', itemUid: item.uid }
      : { kind: 'craft.service-part', target, operation: 'remove' };
  const preview = crafting.previewPartService(payload);
  const refusal = preview ? preview.refusal : coreMessage(inventory.registry, 'gone');
  return {
    label,
    durationSimSeconds,
    payload,
    work,
    itemUid: item.uid,
    refusal: refusal === undefined ? undefined : refusalText(refusal),
  };
};

interface SiteContext {
  source: VehicleInspectionSource;
  vehicleId: number;
  held: ReturnType<typeof heldJob>;
}
type Site = VehicleInstance['sites'][number];

/** A site with a part in it. The site a job holds offers the job's actions in place of a removal. */
const filledSite = (
  { source, vehicleId, held }: SiteContext,
  site: Site,
  fitted: Item,
  siteName: string | undefined,
): VehicleInspectionSiteViewModel => {
  const { inventory, clock } = source;
  const text = claimed(inventory.registry.ui, 'interface')!.screenText.vehicle;
  const job = held?.siteId === site.id ? held : undefined;
  const removal =
    !job && site.service
      ? serviceAction(source, vehicleId, 'remove', {
          label: text.remove,
          fittingId: site.id,
          placement: site,
          item: fitted,
          durationSimSeconds: gameToSimSeconds(clock, site.service.timeGameMinutes),
        })
      : undefined;
  return {
    id: site.id,
    item: fitted,
    label: inventory.name(fitted),
    site: siteName,
    condition: conditionBand(inventory.registry, fitted.condition),
    actions: [...tankPourActions(source, fitted), ...(job?.actions ?? []), ...(removal ? [removal] : [])],
    ...(job ? { progress: job.progress } : {}),
    noPart: undefined,
  };
};

/** An empty site that takes parts, offering each loose part in reach whose content mount matches. */
const vacantSite = (
  { source, vehicleId, held }: SiteContext,
  site: Site,
  service: NonNullable<Site['service']>,
  siteName: string,
): VehicleInspectionSiteViewModel => {
  const { inventory, reach, clock } = source;
  const text = claimed(inventory.registry.ui, 'interface')!.screenText.vehicle;
  const row = {
    id: site.id,
    item: undefined,
    label: fillText(text.empty, { site: siteName }),
    site: undefined,
    condition: undefined,
  };
  if (held?.siteId === site.id) {
    return { ...row, actions: held.actions, progress: held.progress, noPart: undefined };
  }
  const candidates = reach.entries
    .map(({ item }) => item)
    .filter((item) => inventory.registry.items.get(item.type)?.vehicle?.mount === service.mount);
  return {
    ...row,
    actions: candidates.map((item) =>
      serviceAction(source, vehicleId, 'install', {
        label: fillText(text.install, { part: inventory.name(item) }),
        fittingId: site.id,
        placement: site,
        item,
        durationSimSeconds: gameToSimSeconds(clock, service.timeGameMinutes),
      }),
    ),
    noPart: candidates.length === 0 ? text.noPart : undefined,
  };
};

const siteViewModel = (
  context: SiteContext,
  vehicle: VehicleInstance,
  site: Site,
): VehicleInspectionSiteViewModel | undefined => {
  const fitted = vehicle.fittings.find(({ id }) => id === site.id)?.item;
  const { service } = site;
  // A serviceable site resting on a part is always a part-provided site, so it always has a name; see
  // `packages/engine/src/core/vehicleBlueprint.ts`, `vehicleSiteIssue`.
  const siteName = service && site.site ? vehicleSiteName(context.source.inventory.registry, site.site) : undefined;
  if (fitted) {
    return filledSite(context, site, fitted, siteName);
  }
  // A factory-absent site without service rules can't be worked on, so it isn't listed.
  return service && siteName ? vacantSite(context, site, service, siteName) : undefined;
};

/**
 * The opened vehicle's parts and service sites, read from the live build, including vacant sites.
 * Install candidates are the loose parts in reach whose content mount matches the site.
 */
export const vehicleInspectionViewModel = (
  source: VehicleInspectionSource,
  vehicleId: number,
): VehicleInspectionViewModel | undefined => {
  const { inventory } = source;
  const vehicle = inventory.vehicles.get(vehicleId);
  if (!vehicle) {
    return undefined;
  }
  const name = vehicleName(inventory.registry, vehicle);
  const held = heldJob(source, vehicleId);
  const sites = vehicle.sites.flatMap((site) => siteViewModel({ source, vehicleId, held }, vehicle, site) ?? []);
  // The held job leads, so it is found among the many parts; then the sites the player can work on. The stable sort
  // keeps the build's order within each group.
  const serviceable = new Set(vehicle.sites.filter(({ service }) => service).map(({ id }) => id));
  const rank = (id: string) => (id === held?.siteId ? 2 : Number(serviceable.has(id)));
  sites.sort((a, b) => rank(b.id) - rank(a.id));
  return { vehicleId, name, sites };
};
