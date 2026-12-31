/**
 * Vehicle blueprints as exported content: fittings name part items, whose exported models carry each
 * part's mass, centre of mass, baked collision and datums. Loading places those in the vehicle frame.
 */

import { type Indication, indicatingMotionError } from '@skelly/motion/indication';
import { IDENTITY_RIGID, type Motion, reflection, transformMotion } from '@skelly/motion/motion';
import { modelMassKg } from '@skelly/thing-core/mass';
import type { ModelBox, ModelParts } from '@skelly/thing-core/schema';
import { claimed } from './capabilities.ts';
import { type CargoCells, cargoGrid, fitIssue, overlaps, placementRegion, roomBoxes } from './cargoSpace.ts';
import { batteryCapacityMicrojoules } from './consumable.ts';
import type { Registry } from './content.ts';
import { type ConvexSource, piecesOf, transformSource } from './convexQuery.ts';
import { holdsFactoryLiquid } from './fill.ts';
import { admitsType } from './holders.ts';
import type { Item } from './items.ts';
import { vesselAccepts } from './liquids.ts';
import { type ModelPartShape, massCentre, modelPartShapes } from './modelMass.ts';
import type {
  ContentSection,
  ItemDef,
  VehicleAntiRoll,
  VehicleBlueprintDef,
  VehicleBrake,
  VehicleCapability,
  VehicleDriveLink,
  VehicleEngine,
  VehicleFittingDef,
  VehicleGearbox,
  VehicleLockable,
  VehicleSplit,
  VehicleSuspension,
  VehicleTyre,
} from './schema.ts';
import { slotRefusal } from './stowage.ts';
import { admitDrive } from './vehicleDriveline.ts';
import type { VehicleInstance, VehicleWorkPlacement } from './vehicleInstances.ts';
import { carriedIssues } from './vehiclePose.ts';
import { suspensionOf } from './vehicleSuspension.ts';

type Vec3 = readonly [number, number, number];

interface VehicleIssue {
  readonly section: ContentSection;
  readonly id: string;
  readonly path: string;
  readonly message: string;
}

const partModelIssue = (registry: Registry, itemId: string): string | undefined => {
  const item = registry.items.get(itemId)!;
  if (item.model === undefined) {
    return 'a vehicle part needs a model';
  }
  const parts = registry.models.get(item.model)?.parts;
  if (parts === undefined) {
    // A missing model is reported with the item's other references.
    return registry.models.has(item.model) ? `model "${item.model}" exports no part masses` : undefined;
  }
  const bare = Object.keys(parts).filter((id) => parts[id]!.collision === undefined);
  return bare.length === 0 ? undefined : `model "${item.model}" has no baked collision for ${bare.join(', ')}`;
};

/**
 * A part the player can open says how, and a part that cannot open says nothing of opening. A part opens when its
 * model's motion has an `open` stop; one that only turns, as a steering wheel does, is steered rather than opened.
 */
const openingIssue = (registry: Registry, itemId: string): string | undefined => {
  const item = registry.items.get(itemId)!;
  const model = item.model === undefined ? undefined : registry.models.get(item.model);
  const opens = model?.motion?.stops.some(({ name }) => name === 'open') ?? false;
  if (opens && !item.vehicle?.opening) {
    return 'a part whose model opens needs an opening';
  }
  return !opens && item.vehicle?.opening ? 'only a part whose model opens has an opening' : undefined;
};

/** The capabilities of the pedals a driver presses, each posed from its model's `rest` stop to its `pressed` one. */
export const PEDAL_CONTROLS = [
  'clutch_control',
  'brake_control',
  'throttle_control',
] as const satisfies readonly VehicleCapability[];

export type PedalControl = (typeof PEDAL_CONTROLS)[number];

/** A pedal works one control and its model moves from rest to pressed. */
const controlIssue = (registry: Registry, itemId: string): string | undefined => {
  const item = registry.items.get(itemId)!;
  const model = item.model === undefined ? undefined : registry.models.get(item.model);
  const pedals = PEDAL_CONTROLS.filter((control) => item.vehicle?.capabilities.includes(control));
  if (pedals.length > 1) {
    return `a pedal works one control, not ${pedals.join(' and ')}`;
  }
  const stops = model?.motion?.stops.map(({ name }) => name) ?? [];
  return pedals.length === 1 && !(stops.includes('rest') && stops.includes('pressed'))
    ? "a pedal's model moves from rest to pressed"
    : undefined;
};

/**
 * A model that shows a value turns about one pivot from rest to full scale. The model schema cannot see that, since it
 * holds the motion and what it shows apart, so the fault is the model's and is reported on its motion.
 */
const gaugeIssues = (registry: Registry): VehicleIssue[] =>
  [...registry.models.values()].flatMap(({ id, indicates, motion }): VehicleIssue[] => {
    const message = indicates && (motion ? indicatingMotionError(motion) : 'a model that shows a value needs a motion');
    return message ? [{ section: 'models', id, path: '.motion', message }] : [];
  });

/** A car starts on what its batteries hold and charges them back, so each of them can hold charge. */
const chargeIssues = (registry: Registry, itemId: string): PathIssue[] =>
  registry.items.get(itemId)!.vehicle!.capabilities.includes('battery') &&
  batteryCapacityMicrojoules(registry, itemId) === undefined
    ? [['.consumable', 'a vehicle part with the battery capability is rechargeable']]
    : [];

/** Whether a part's model moves as what the part is for needs: to open or to work a control. */
const motionIssues = (registry: Registry, itemId: string): PathIssue[] => {
  const opening = openingIssue(registry, itemId);
  const control = controlIssue(registry, itemId);
  return [
    ...(opening ? [['.vehicle.opening', opening] as const] : []),
    ...(control ? [['.vehicle.capabilities', control] as const] : []),
  ];
};

const ratingIssue = ({
  capabilities,
  ratedLoadKg,
}: {
  capabilities: readonly VehicleCapability[];
  ratedLoadKg?: number | undefined;
}) => {
  const lifts = capabilities.includes('lift');
  if (lifts && ratedLoadKg === undefined) {
    return 'a lifting part needs a rated load';
  }
  return !lifts && ratedLoadKg !== undefined ? 'only a lifting part has a rated load' : undefined;
};

/** A suspension, a spring or an anti-roll bar acts on the wheels resting on the part, so only a part others rest on has one. */
const couplingIssue = (
  capabilities: readonly VehicleCapability[],
  coupling: VehicleSuspension | VehicleAntiRoll | number | undefined,
  what: string,
) =>
  coupling && !capabilities.includes('structure')
    ? `only a structure part, which others rest on, has ${what}`
    : undefined;

/** A differential a driver locks is one the part has: between the outputs of its split, or between its wheels. */
const lockableIssues = ({
  capabilities,
  finalDrive,
  split,
  coupled,
  lockable,
}: Pick<
  NonNullable<ItemDef['vehicle']>,
  'capabilities' | 'finalDrive' | 'split' | 'coupled' | 'lockable'
>): PathIssue[] => {
  if (!lockable) {
    return [];
  }
  const path = '.vehicle.lockable';
  if (lockable.role !== 'centre') {
    return capabilities.includes('axle') && finalDrive !== undefined
      ? []
      : [[path, 'only an axle with a final drive has a differential between its wheels']];
  }
  const issues: PathIssue[] = [];
  if (!(split && capabilities.includes('transmission'))) {
    issues.push([path, 'only a transmission part with a split has a centre differential']);
  }
  if (coupled) {
    issues.push([path, 'a part whose outputs are coupled has no centre differential to lock']);
  }
  return issues;
};

/** An engine is the part that makes the drive, and a gearbox or a split belongs to a part that passes it on. */
const driveDataIssues = ({
  capabilities,
  engine,
  gearbox,
  finalDrive,
  split,
  coupled,
  lockable,
  lowRange,
}: NonNullable<ItemDef['vehicle']>): PathIssue[] => {
  const issues: PathIssue[] = [];
  if (capabilities.includes('power') !== (engine !== undefined)) {
    issues.push(['.vehicle.engine', 'a power part, and only one, has an engine']);
  }
  if (gearbox && !capabilities.includes('transmission')) {
    issues.push(['.vehicle.gearbox', 'only a transmission part has gears']);
  }
  if (split && !(capabilities.includes('transmission') || finalDrive !== undefined)) {
    issues.push(['.vehicle.split', 'only a transmission part or one with a final drive divides the drive']);
  }
  if (coupled !== undefined && !split) {
    issues.push(['.vehicle.coupled', 'only a part that divides the drive couples its outputs']);
  }
  issues.push(...lockableIssues({ capabilities, finalDrive, split, coupled, lockable }));
  if (lowRange !== undefined && !capabilities.includes('transmission')) {
    issues.push(['.vehicle.lowRange', 'only a transmission part has a low range']);
  }
  return issues;
};

type PathIssue = readonly [path: string, message: string];

/** Voices on a part that cannot sound them, and ground rows that name no sound event, so a typo is not silently unheard. */
const voiceIssues = (part: NonNullable<ItemDef['vehicle']>, { sounds }: Pick<Registry, 'sounds'>): PathIssue[] => {
  const issues: PathIssue[] = [];
  if (part.engineVoice && !part.capabilities.includes('power')) {
    issues.push(['.vehicle.engineVoice', 'only a power part has an engine voice']);
  }
  if (part.engineVoice && !part.engine) {
    issues.push(['.vehicle.engine', 'an engine voice needs engine data, whose idle and redline it is read against']);
  }
  if (part.tyreVoice && !part.capabilities.includes('wheel')) {
    issues.push(['.vehicle.tyreVoice', 'only a wheel part has a tyre voice']);
  }
  for (const ground of Object.keys(part.tyreVoice?.grounds ?? {})) {
    if (!sounds.has(ground)) {
      issues.push([`.vehicle.tyreVoice.grounds.${ground}`, `no sound event "${ground}"`]);
    }
  }
  return issues;
};

/** An engine burns a liquid some pack registers, so a typo is refused at the engine rather than at every tank. */
const engineFuelIssues = (
  { engine }: NonNullable<ItemDef['vehicle']>,
  { liquids }: Pick<Registry, 'liquids'>,
): PathIssue[] => (engine && !liquids.has(engine.fuel) ? [['.vehicle.engine.fuel', `no liquid "${engine.fuel}"`]] : []);

const partMetadataIssues = (
  part: NonNullable<ItemDef['vehicle']>,
  registry: Pick<Registry, 'sounds' | 'liquids'>,
): PathIssue[] => {
  const issues: PathIssue[] = [];
  if (part.cargoSpace && !part.addon) {
    issues.push(['.vehicle.addon', 'a cargo space needs an add-on face requirement']);
  }
  if (part.service && part.service.mount !== part.mount) {
    issues.push(['.vehicle.service.mount', 'work requirements must match the part mount']);
  }
  const rating = ratingIssue(part);
  if (rating) {
    issues.push(['.vehicle', rating]);
  }
  const suspension = couplingIssue(part.capabilities, part.suspension, 'a suspension');
  if (suspension) {
    issues.push(['.vehicle.suspension', suspension]);
  }
  const antiRoll = couplingIssue(part.capabilities, part.antiRoll, 'an anti-roll bar');
  if (antiRoll) {
    issues.push(['.vehicle.antiRoll', antiRoll]);
  }
  const spring = couplingIssue(part.capabilities, part.springCyclesPerSimSecond, 'a spring');
  if (spring) {
    issues.push(['.vehicle.springCyclesPerSimSecond', spring]);
  }
  issues.push(...driveDataIssues(part), ...voiceIssues(part, registry), ...engineFuelIssues(part, registry));
  if (part.tyre !== undefined && !part.capabilities.includes('wheel') && !part.capabilities.includes('track')) {
    issues.push(['.vehicle.tyre', 'only a wheel or track part has a tyre']);
  }
  // A brake holds what rests on its part, so one on a wheel or a track itself would hold nothing and say nothing of it.
  if (part.brake && (part.capabilities.includes('wheel') || part.capabilities.includes('track'))) {
    issues.push(['.vehicle.brake', 'a brake belongs to the part a wheel rests on or a track runs round']);
  }
  return issues;
};

/** A part's mount is a known one, and the part does what the mount promises. */
/** Needs that name no place a part provides, and steering needs on a part that steers nothing. */
const needIssues = ({ items }: Registry, id: string, part: NonNullable<ItemDef['vehicle']>): PathIssue[] => [
  ...(part.steeringNeeds && !part.capabilities.includes('steered')
    ? [['.vehicle.steeringNeeds', 'only a steered part steers'] as const]
    : []),
  ...(
    [
      ['.vehicle.brake.needs', part.brake?.needs],
      ['.vehicle.steeringNeeds', part.steeringNeeds],
      ['.vehicle.engine.needs.start', part.engine?.needs?.start],
      ['.vehicle.engine.needs.run', part.engine?.needs?.run],
      ['.vehicle.engine.needs.charge', part.engine?.needs?.charge],
    ] as const
  ).flatMap(([path, needs = []]) =>
    needs.flatMap(({ key, provider = id }): PathIssue[] =>
      Object.hasOwn(items.get(provider)?.vehicle?.sites ?? {}, key)
        ? []
        : [[path, `part "${provider}" provides no place "${key}"`]],
    ),
  ),
];

/**
 * A cargo space's one pocket is its floor. Kit in a slot of its own would block while its reservation is undrawn, and
 * liquid of its own would weigh as if it lay on that floor.
 */
const cargoContainerIssues = ({ vehicle, container, vessel }: ItemDef): PathIssue[] =>
  vehicle?.cargoSpace
    ? [
        ...(container
          ? [
              [
                '.container',
                "a cargo space's one pocket is its floor, so it has no pockets or slots of its own",
              ] as const,
            ]
          : []),
        ...(vessel ? [['.vessel', 'a cargo space holds what lies on its floor, so it is no vessel'] as const] : []),
      ]
    : [];

const mountIssues = (part: NonNullable<ItemDef['vehicle']>, { vehicleMounts }: Registry): PathIssue[] => {
  if (part.mount === undefined) {
    return [];
  }
  const mount = vehicleMounts.get(part.mount);
  if (!mount) {
    return [['.vehicle.mount', `no vehicle mount "${part.mount}"`]];
  }
  if (!part.capabilities.includes(mount.capability)) {
    return [['.vehicle.capabilities', `mount "${mount.id}" takes parts with "${mount.capability}"`]];
  }
  return (mount.capability === 'wheel' || mount.capability === 'track') && !part.tyre
    ? [['.vehicle.tyre', `a ${mount.capability} of mount "${mount.id}" needs a tyre`]]
    : [];
};

/** The room a wheel takes about its axle, in its own frame: how far it reaches below, and to either side. */
const wheelRoom = (registry: Registry, part: string) => {
  const at: VehicleFittingDef['at'] = [0, 0, 0];
  const { collision } = placeFitting(registry, { id: part, part, at, supportedBy: [] });
  return [
    { what: 'rolling radius', metres: rollingRadius(at, collision) },
    // A wheel is drawn as the near side's, which faces out towards -x.
    { what: 'outer side', metres: Math.min(...collision.map((box) => box.min[0])) },
    { what: 'inner side', metres: Math.max(...collision.map((box) => box.max[0])) },
  ];
};

/**
 * Wheels of one mount that take different room, so one that goes on in another's place could foul the build or meet
 * the ground elsewhere. Grip and wear may differ.
 */
const mountRoomIssues = (registry: Registry, unsound: ReadonlySet<string>): VehicleIssue[] => {
  const first = new Map<string, { id: string; room: ReturnType<typeof wheelRoom> }>();
  return [...registry.items.values()].flatMap(({ id, vehicle }): VehicleIssue[] => {
    const mount = vehicle?.mount;
    if (mount === undefined || unsound.has(id) || registry.vehicleMounts.get(mount)?.capability !== 'wheel') {
      return [];
    }
    const room = wheelRoom(registry, id);
    const other = first.get(mount);
    if (!other) {
      first.set(mount, { id, room });
      return [];
    }
    return room
      .filter(({ metres }, i) => Math.abs(metres - other.room[i]!.metres) > 1e-6)
      .map(({ what }) => ({
        section: 'items' as const,
        id,
        path: '.model',
        message: `wheels of mount "${mount}" differ in ${what}: "${other.id}" and "${id}"`,
      }));
  });
};

/**
 * Why a site reference does not name a part-provided site: its provider is no vehicle part, provides no site under
 * that key, or the position is missing, unknown or given to a site that takes none. Content and saved builds share it.
 */
export const vehicleSiteIssue = (
  registry: Registry,
  { provider, key, position }: Readonly<NonNullable<VehicleFittingDef['site']>>,
): string | undefined => {
  const part = registry.items.get(provider)?.vehicle;
  if (!part) {
    return `provider "${provider}" is not a vehicle part`;
  }
  const names = part.sites?.[key];
  if (names === undefined) {
    return `part "${provider}" provides no site "${key}"`;
  }
  if (typeof names === 'string') {
    return position === undefined ? undefined : `site "${provider}/${key}" takes no position`;
  }
  if (position === undefined) {
    return `site "${provider}/${key}" needs a position`;
  }
  return Object.hasOwn(names, position) ? undefined : `site "${provider}/${key}" has no position "${position}"`;
};

/** A site as both a blueprint fitting and a saved build's site carry it. */
type SitePlacement = Pick<VehicleFittingDef, 'service' | 'site' | 'supportedBy'>;

/** Whether `part` carries `site` as its provider does: it is the provider, or goes on its mount and provides it too. */
export const standsIn = (registry: Registry, site: NonNullable<VehicleFittingDef['site']>, part: string): boolean => {
  if (part === site.provider) {
    return true;
  }
  const mount = registry.items.get(site.provider)?.vehicle?.mount;
  return (
    mount !== undefined &&
    registry.items.get(part)?.vehicle?.mount === mount &&
    vehicleSiteIssue(registry, { ...site, provider: part }) === undefined
  );
};

/**
 * The one site rule for content and saved builds alike. Each serviceable site resting on a part names the
 * part-provided site it is; the part it names as provider, or one that stands in for it, is one it rests on; and no
 * two sites read alike. The blueprint only places parts, so the providing part owns the name. A root rests on nothing,
 * so no part provides its site and it carries none; how long a vacant root's site lasts while another root remains is the #322 builder's
 * question. `partOf` gives the part fitted at a support, or nothing while that support stands empty: a site is refused
 * only when every support is fitted and none is its provider, so an emptied support, such as a strut taken off after
 * its wheel, does not invalidate a reachable build. Returns each issue's site index, path within it and message.
 */
export const vehicleSitesIssues = (
  registry: Registry,
  sites: readonly SitePlacement[],
  partOf: (support: string) => string | undefined,
): (readonly [index: number, path: string, message: string])[] => {
  const seen = new Set<string>();
  return sites.flatMap(({ service, site, supportedBy }, i): (readonly [number, string, string])[] => {
    if (!site) {
      return service && supportedBy.length > 0
        ? [[i, '.site', 'a serviceable site resting on a part needs the part-provided site it is']]
        : [];
    }
    const issue = vehicleSiteIssue(registry, site);
    if (issue) {
      return [[i, '.site', issue]];
    }
    const fitted = supportedBy.map(partOf);
    if (fitted.every((part) => part !== undefined && !standsIn(registry, site, part))) {
      return [[i, '.site.provider', `no part this site rests on is "${site.provider}"`]];
    }
    // Alike by the part it names, or by the fitted one that carries it: two providers that stand in for each other are
    // one place on it.
    const carriers = supportedBy.filter((_, at) => fitted[at] !== undefined && standsIn(registry, site, fitted[at]));
    const identities = [{ provider: site.provider }, ...carriers.map((support) => ({ support }))].map((of) =>
      JSON.stringify([of, site.key, site.position ?? null]),
    );
    if (identities.some((identity) => seen.has(identity))) {
      return [[i, '.site', 'another site reads alike; give each repeated site its own position']];
    }
    for (const identity of identities) {
      seen.add(identity);
    }
    return [];
  });
};

const siteIssues = (registry: Registry, fittings: readonly VehicleFittingDef[]): PathIssue[] => {
  const partOf = new Map(fittings.map(({ id, part }) => [id, part]));
  return vehicleSitesIssues(registry, fittings, (support) => partOf.get(support)).map(
    ([i, path, message]): PathIssue => [`.fittings[${i}]${path}`, message],
  );
};

const cargoSizeIssue = (item: ItemDef, fitting: VehicleFittingDef): string | undefined => {
  if (item.vehicle?.cargoSpace) {
    return fitting.cargo ? undefined : 'a cargo space needs its size';
  }
  return fitting.cargo && `item "${item.id}" is not a cargo space`;
};

const bracingIssue = (registry: Registry, fittings: readonly VehicleFittingDef[]): PathIssue[] => {
  const fitted = fittings.flatMap(({ part }) => registry.items.get(part)?.vehicle?.capabilities ?? []);
  return fitted.includes('lift') && !fitted.includes('stabiliser')
    ? [['.fittings', 'a vehicle that lifts needs a stabiliser fitted']]
    : [];
};

/** Fittings naming no vehicle part, cargo sizes on the wrong parts, broken supports, and lifting unbraced. */
const fittingIssues = (registry: Registry, fittings: readonly VehicleFittingDef[]): PathIssue[] => [
  ...fittings.flatMap((fitting, i): PathIssue[] => {
    const item = registry.items.get(fitting.part);
    if (!item?.vehicle) {
      const message = item ? `item "${fitting.part}" is not a vehicle part` : `no item "${fitting.part}"`;
      return [[`.fittings[${i}].part`, message]];
    }
    const message = cargoSizeIssue(item, fitting);
    return message ? [[`.fittings[${i}].cargo`, message]] : [];
  }),
  ...fittings.flatMap(({ finish }, i): PathIssue[] =>
    finish === undefined || registry.finishes.has(finish) ? [] : [[`.fittings[${i}].finish`, `no finish "${finish}"`]],
  ),
  ...fittings.flatMap(({ part, service }, i): PathIssue[] => {
    if (service === undefined) {
      return [];
    }
    const path = `.fittings[${i}].service.mount`;
    if (!registry.vehicleMounts.has(service.mount)) {
      return [[path, `no vehicle mount "${service.mount}"`]];
    }
    const vehicle = registry.items.get(part)?.vehicle;
    return vehicle && vehicle.mount !== service.mount
      ? [[path, `"${part}" is not of mount "${service.mount}", so it could not be refitted here`]]
      : [];
  }),
  ...supportProblems(fittings).map((message): PathIssue => ['.fittings', message]),
  ...bracingIssue(registry, fittings),
  ...siteIssues(registry, fittings),
  ...fittings.flatMap((fitting, i) => stowedIssues(registry, fitting, `.fittings[${i}].stowed`)),
  ...fittings.flatMap((fitting, i) => stowedFillIssues(registry, fitting, `.fittings[${i}].stowedFill`)),
  ...fittings.flatMap(({ id, behind }, i): PathIssue[] => {
    const closure = behind === undefined ? undefined : fittings.find((other) => other.id === behind);
    const movable = closure && (closure.service !== undefined || registry.items.get(closure.part)?.vehicle?.opening);
    if (behind === undefined || (movable && closure.id !== id)) {
      return [];
    }
    return [[`.fittings[${i}].behind`, `no other fitting "${behind}" that opens or comes off`]];
  }),
  ...openingIssues(registry, fittings),
  ...fillerIssues(registry, fittings),
  ...wayInIssues(registry, fittings),
];

/**
 * A way in belongs to a seat and names openings the build has that only parts a body enters by shut. A seat names each
 * opening once over all its ways, so an opening a player aims at names its way. That the owner binds each of its
 * openings is `openingIssues`' rule.
 */
const wayInIssues = (registry: Registry, fittings: readonly VehicleFittingDef[]): PathIssue[] =>
  fittings.flatMap(({ part, wayIn }, i): PathIssue[] => {
    if (wayIn === undefined) {
      return [];
    }
    const path = `.fittings[${i}].wayIn`;
    if (!registry.items.get(part)?.vehicle?.capabilities.includes('seat')) {
      return [[path, 'only a seat has a way in']];
    }
    const named = new Set<string>();
    return wayIn.flatMap((way, k) =>
      way.flatMap(({ owner, opening }, j): PathIssue[] => {
        const step = `${path}[${k}][${j}]`;
        const holder = fittings.find((other) => other.id === owner);
        const model = registry.models.get(registry.items.get(holder?.part ?? '')?.model ?? '');
        if (!(holder && model?.openings?.some(({ id }) => id === opening))) {
          return [[step, `no fitting "${owner}" with an opening "${opening}"`]];
        }
        if (named.has(`${owner}/${opening}`)) {
          return [[step, `opening "${opening}" of "${owner}" is passed twice`]];
        }
        named.add(`${owner}/${opening}`);
        return (holder.openings?.[opening] ?? []).flatMap((closureId): PathIssue[] => {
          const closure = fittings.find((other) => other.id === closureId);
          return registry.items.get(closure?.part ?? '')?.vehicle?.capabilities.includes('entry')
            ? []
            : [[step, `closure "${closureId}" is not a part a body enters by`]];
        });
      }),
    );
  });

/**
 * A fitting binds exactly the openings its part's model declares, each to other fittings that open or to null for a
 * side open by design, and no closure fitting shuts two openings; see
 * `packages/skelly-assets/docs/decisions/0028-vehicle-openings.md`.
 */
const openingIssues = (registry: Registry, fittings: readonly VehicleFittingDef[]): PathIssue[] => {
  const bound = new Set<string>();
  return fittings.flatMap(({ id, part, openings = {} }, i): PathIssue[] => {
    const declared = (registry.models.get(registry.items.get(part)?.model ?? '')?.openings ?? []).map(
      (opening) => opening.id,
    );
    const path = `.fittings[${i}].openings`;
    return [
      ...declared
        .filter((port) => !(port in openings))
        .map((port): PathIssue => [path, `opening "${port}" of part "${part}" is bound to no closure`]),
      ...Object.entries(openings).flatMap(([port, closureIds]): PathIssue[] => {
        if (!declared.includes(port)) {
          return [[`${path}.${port}`, `part "${part}" has no opening "${port}"`]];
        }
        return (closureIds ?? []).flatMap((closureId, j): PathIssue[] => {
          const closure = fittings.find((other) => other.id === closureId);
          if (!(closure && closure.id !== id && registry.items.get(closure.part)?.vehicle?.opening)) {
            return [[`${path}.${port}`, `no other fitting "${closureId}" that opens`]];
          }
          if (closureIds?.indexOf(closureId) !== j) {
            return [[`${path}.${port}`, `closure "${closureId}" is listed twice`]];
          }
          if (bound.has(closureId)) {
            return [[`${path}.${port}`, `closure "${closureId}" already shuts another opening`]];
          }
          bound.add(closureId);
          return [];
        });
      }),
    ];
  });
};

/**
 * A fitting binds exactly the fillers its part's model draws, each to a fuel tank fitting, its own included, or to null
 * for a cap that leads to no tank, and no tank is filled by two caps. A build that draws any cap leaves no fuel tank
 * unfilled; see `packages/skelly-assets/docs/decisions/0030-vehicle-fillers.md`.
 */
const fillerIssues = (registry: Registry, fittings: readonly VehicleFittingDef[]): PathIssue[] => {
  const filled = new Set<string>();
  const holdsFuel = (part: string) => registry.items.get(part)?.vehicle?.capabilities.includes('fuel') ?? false;
  const drawnBy = (part: string) =>
    (registry.models.get(registry.items.get(part)?.model ?? '')?.fillers ?? []).map(({ id }) => id);
  const bindings = fittings.flatMap(({ part, fillers = {} }, i): PathIssue[] => {
    const drawn = drawnBy(part);
    const path = `.fittings[${i}].fillers`;
    return [
      ...drawn
        .filter((port) => !(port in fillers))
        .map((port): PathIssue => [path, `filler "${port}" of part "${part}" is bound to no tank`]),
      ...Object.entries(fillers).flatMap(([port, tankId]): PathIssue[] => {
        if (!drawn.includes(port)) {
          return [[`${path}.${port}`, `part "${part}" has no filler "${port}"`]];
        }
        if (tankId === null) {
          return [];
        }
        const tank = fittings.find((other) => other.id === tankId);
        if (!(tank && holdsFuel(tank.part))) {
          return [[`${path}.${port}`, `no fuel tank fitting "${tankId}"`]];
        }
        if (filled.has(tankId)) {
          return [[`${path}.${port}`, `tank "${tankId}" is already filled by another filler`]];
        }
        filled.add(tankId);
        return [];
      }),
    ];
  });
  if (!fittings.some(({ part }) => drawnBy(part).length > 0)) {
    return bindings;
  }
  const unfilled = fittings.flatMap(({ id, part }, i): PathIssue[] =>
    holdsFuel(part) && !filled.has(id) ? [[`.fittings[${i}]`, `no filler fills fuel tank "${id}"`]] : [],
  );
  return [...bindings, ...unfilled];
};

/** A load-out names slot pockets of the part's container, each with an item that slot seats and the container admits. */
const stowedIssues = (registry: Registry, { part, stowed }: VehicleFittingDef, path: string): PathIssue[] =>
  Object.entries(stowed ?? {}).flatMap(([slot, type]): PathIssue[] => {
    const container = registry.items.get(part)?.container;
    const item = registry.items.get(type);
    if (!container?.pockets.some((pocket) => pocket.slot === slot)) {
      return [[`${path}.${slot}`, `part "${part}" has no slot pocket "${slot}"`]];
    }
    if (!item) {
      return [[`${path}.${slot}`, `no item "${type}"`]];
    }
    const refusal = admitsType(container, item)
      ? slotRefusal(registry, { owner: part, id: slot }, { type, count: 1 }, [])
      : 'slotNotFor';
    return refusal ? [[`${path}.${slot}`, `slot "${slot}" does not seat "${type}"`]] : [];
  });

/** Every stowed vessel that leaves its factory holding liquid has a drawn fill, and only such a vessel has one. */
const stowedFillIssues = (registry: Registry, { stowed = {}, stowedFill = {} }: VehicleFittingDef, path: string) => [
  ...Object.entries(stowed)
    .filter(([slot, type]) => holdsFactoryLiquid(registry, type) && !Object.hasOwn(stowedFill, slot))
    .map(([slot, type]): PathIssue => [`${path}.${slot}`, `slot "${slot}" stows "${type}", which needs a fill spread`]),
  ...Object.keys(stowedFill)
    .filter((slot) => !(Object.hasOwn(stowed, slot) && holdsFactoryLiquid(registry, stowed[slot]!)))
    .map((slot): PathIssue => [`${path}.${slot}`, `slot "${slot}" stows no vessel that comes holding liquid`]),
];

/** Each fitting placed beside all the others: cargo spaces off their free floor, and parts inside one. */
const placementIssues = (
  registry: Registry,
  fittings: readonly VehicleFittingDef[],
  cellMetres: number | undefined,
): PathIssue[] => {
  if (cellMetres === undefined) {
    return [['.fittings', 'a cargo space needs the inventory cell size']];
  }
  const placed = fittings.map((fitting) => placeFitting(registry, fitting));
  return placed.flatMap((fitting, i): PathIssue[] => {
    const message = fitIssue(
      placed.filter((other) => other !== fitting),
      fitting,
      cellMetres,
    );
    return message ? [[`.fittings[${i}]`, message]] : [];
  });
};

/** Spinning fittings that cannot roll: a rim whose collision stops at or above its axle would spin without limit. */
const spinIssues = (registry: Registry, vehicle: string, fittings: readonly VehicleFittingDef[]): PathIssue[] =>
  fittings.flatMap((fitting, i): PathIssue[] => {
    if (!fitting.spin) {
      return [];
    }
    const radius = rollingRadius(fitting.at, placeFitting(registry, fitting).collision);
    return radius > 0 && Number.isFinite(radius)
      ? []
      : [
          [
            `.fittings[${i}].spin`,
            `vehicle "${vehicle}" fitting "${fitting.id}" spins with rolling radius ${radius}; its collision must reach below its axle`,
          ],
        ];
  });

/**
 * Suspension parts and anti-roll bars that leave a factory build's wheels uncoupled: each must carry the wheels its
 * kind pairs.
 */
const couplingIssues = (registry: Registry, fittings: readonly VehicleFittingDef[]): PathIssue[] => {
  const couples = ({ part }: VehicleFittingDef) => {
    const vehicle = registry.items.get(part)?.vehicle;
    return vehicle?.suspension !== undefined || vehicle?.antiRoll !== undefined;
  };
  if (!fittings.some(couples)) {
    return [];
  }
  const placed = fittings.map((fitting) => placeFitting(registry, fitting));
  const wheels = fittings.flatMap(({ id, at }, index) =>
    placed[index]!.capabilities.includes('wheel') ? [{ fittingId: id, axle: at }] : [],
  );
  return suspensionOf(placed, wheels).issues.map((issue): PathIssue => ['.fittings', issue]);
};

/**
 * What a fitting's drive and the reach of it are read from, without placing its model: a cargo space's body needs the
 * inventory cell size, which the drive does not.
 */
export const driveFittingOf = (registry: Registry, fitting: VehicleFittingDef) => {
  const vehicle = registry.items.get(fitting.part)?.vehicle;
  return {
    id: fitting.id,
    supportedBy: fitting.supportedBy,
    capabilities: vehicle?.capabilities ?? [],
    ...placeDrive(vehicle ?? {}, fitting),
  };
};

/** Drive links a factory build's parts cannot carry; each fitting is its own site. */
const driveIssues = (registry: Registry, fittings: readonly VehicleFittingDef[]): PathIssue[] => {
  const fitted = fittings.map((fitting) => driveFittingOf(registry, fitting));
  const admission = admitDrive(fitted, fitted);
  return admission.ok
    ? []
    : admission.issues.map(([id, message]): PathIssue => ['.fittings', `fitting "${id}" ${message}`]);
};

/**
 * Brakes a factory build that drives goes without: a pedal brake and a handbrake on parts its wheels or tracks rest on,
 * since a brake holds only what rests on its part (`src/core/vehicleBrakes.ts`, `brakesOf`). A wheel a track runs
 * round turns with the band, so only a brake the track itself rests on holds it. A build that drives with none could
 * not stop, and one with no handbrake could not be left on a slope.
 */
const brakeIssues = (registry: Registry, fittings: readonly VehicleFittingDef[]): PathIssue[] => {
  if (!fittings.some(({ drive }) => drive)) {
    return [];
  }
  const placed = fittings.map((fitting) => placeFitting(registry, fitting));
  const tracks = placed.filter(({ capabilities }) => capabilities.includes('track'));
  const banded = new Set(tracks.flatMap(({ supportedBy }) => supportedBy));
  const running = [
    ...tracks,
    ...placed.filter(({ id, capabilities }) => capabilities.includes('wheel') && !banded.has(id)),
  ];
  const holding = placed.flatMap(({ id, brake }) =>
    brake && running.some(({ supportedBy }) => supportedBy.includes(id)) ? [brake] : [],
  );
  return [
    ...(holding.length === 0
      ? [['.fittings', 'a build that drives needs a brake on a part its wheels or tracks rest on'] as const]
      : []),
    ...(holding.some(({ handbrakeNewtonMetres }) => handbrakeNewtonMetres !== undefined)
      ? []
      : [['.fittings', 'a build that drives needs a handbrake on a part its wheels or tracks rest on'] as const]),
  ];
};

/**
 * Fuel tanks that do not take what an engine of the same vehicle burns: a petrol tank on a diesel truck could never be
 * filled with the fuel that runs it.
 */
const fuelIssues = (registry: Registry, fittings: readonly VehicleFittingDef[]): PathIssue[] => {
  const burnt = fittings.flatMap(({ part }) => {
    const fuel = registry.items.get(part)?.vehicle?.engine?.fuel;
    return fuel === undefined ? [] : [{ engine: part, fuel }];
  });
  return fittings.flatMap(({ part }, i): PathIssue[] => {
    const item = registry.items.get(part);
    if (!(item?.vessel && item.vehicle?.capabilities.includes('fuel'))) {
      return [];
    }
    const { vessel } = item;
    return burnt
      .filter(({ fuel }) => !vesselAccepts(vessel, fuel))
      .map(
        ({ engine, fuel }): PathIssue => [
          `.fittings[${i}]`,
          `fuel tank "${part}" does not take "${fuel}", which engine "${engine}" burns`,
        ],
      );
  });
};

/** A blueprint's own issues; it is placed only once its references and parts are sound. */
const blueprintIssues = (
  registry: Registry,
  blueprint: VehicleBlueprintDef,
  unsound: ReadonlySet<string>,
  cellMetres: number | undefined,
): PathIssue[] => {
  const { id, fittings } = blueprint;
  const found = fittingIssues(registry, fittings);
  if (found.length > 0 || fittings.some(({ part }) => unsound.has(part))) {
    return found;
  }
  const addons = fittings.some(({ part }) => registry.items.get(part)?.vehicle?.addon);
  return [
    ...spinIssues(registry, id, fittings),
    ...carriedIssues(fittings.map((fitting) => ({ ...fitting, moves: partMoves(registry, fitting.part) }))).map(
      (issue): PathIssue => ['.fittings', issue],
    ),
    ...(addons ? placementIssues(registry, fittings, cellMetres) : []),
    ...couplingIssues(registry, fittings),
    ...driveIssues(registry, fittings),
    ...brakeIssues(registry, fittings),
    ...fuelIssues(registry, fittings),
    ...coverIssues(registry, fittings),
    // Placing a factory cargo space needs the cell size, without which `placementIssues` has no say either.
    ...(cellMetres === undefined ? [] : emptySiteIssues(registry, blueprint, unsound)),
  ];
};

/**
 * A battery is worked on behind the bonnet that lies over its tray, by the models' own boxes, and behind nothing where
 * none does: a `behind` written by hand could otherwise drift from what a player sees. The tray is the part the
 * battery's site names, and every support where it has no site.
 */
const coverIssues = (registry: Registry, fittings: readonly VehicleFittingDef[]): PathIssue[] => {
  const can = (fitting: VehicleFittingDef, capability: VehicleCapability): boolean =>
    registry.items.get(fitting.part)!.vehicle!.capabilities.includes(capability);
  const bonnets = fittings.filter((fitting) => can(fitting, 'bonnet'));
  return fittings.flatMap((fitting, i): PathIssue[] => {
    if (!can(fitting, 'battery')) {
      return [];
    }
    const trays = fittings.filter(
      ({ id, part }) => fitting.supportedBy.includes(id) && (!fitting.site || part === fitting.site.provider),
    );
    const boxes = trays.flatMap((tray) => placeFitting(registry, tray).collision);
    const over = bonnets.filter((bonnet) =>
      placeFitting(registry, bonnet).collision.some((lid) => boxes.some((box) => liesOver(lid, box))),
    );
    const path = `.fittings[${i}].behind`;
    if (over.length > 1) {
      const names = over.map(({ id }) => `"${id}"`).join(' and ');
      return [[path, `${names} both lie over this battery's tray, and it can be behind only one`]];
    }
    if (fitting.behind === over[0]?.id) {
      return [];
    }
    const message = over[0]
      ? `"${over[0].id}" lies over this battery, so it is behind it`
      : 'no bonnet lies over this battery';
    return [[path, message]];
  });
};

/** Whether the boxes of `tops` that lie level with the bottom of `box` cover all of its plan. */
const bearsOn = (box: ModelBox, tops: readonly ModelBox[]): boolean => {
  // Exported collision is float metres; this absorbs its rounding.
  const level = tops.filter(({ max }) => Math.abs(max[1] - box.min[1]) < 1e-6);
  const cuts = (axis: 0 | 2): number[] =>
    [...new Set([box.min[axis], box.max[axis], ...level.flatMap(({ min, max }) => [min[axis], max[axis]])])]
      .filter((value) => value >= box.min[axis] && value <= box.max[axis])
      .sort((a, b) => a - b);
  const middles = (edges: number[]) => edges.slice(1).map((edge, i) => (edge + edges[i]!) / 2);
  return middles(cuts(0)).every((x) =>
    middles(cuts(2)).every((z) => level.some(({ min, max }) => x > min[0] && x < max[0] && z > min[2] && z < max[2])),
  );
};

/**
 * The places a blueprint leaves empty: each stands on fittings it names, and every part its mount takes would bear
 * wholly on them there, clear of the factory's parts and of what the other places would hold.
 */
const emptySiteIssues = (
  registry: Registry,
  { fittings, emptySites = [] }: VehicleBlueprintDef,
  unsound: ReadonlySet<string>,
): PathIssue[] => {
  const parts = new Map(fittings.map(({ id, part }) => [id, part]));
  const siteProblems = vehicleSitesIssues(registry, [...fittings, ...emptySites], (support) => parts.get(support))
    .filter(([i]) => i >= fittings.length)
    .map(([i, path, message]): PathIssue => [`.emptySites[${i - fittings.length}]${path}`, message]);
  if (siteProblems.length > 0) {
    return siteProblems;
  }
  const factory = fittings.map((fitting) => placeFitting(registry, fitting));
  const offered: PlacedFitting[] = [];
  return emptySites.flatMap((site, i): PathIssue[] => {
    const path = `.emptySites[${i}]`;
    const absent = site.supportedBy.find((support) => !parts.has(support));
    if (absent !== undefined) {
      return [[`${path}.supportedBy`, `no fitting "${absent}"`]];
    }
    const { mount } = site.service;
    const takes = [...registry.items.values()].filter(
      ({ id, vehicle, model }) =>
        vehicle?.mount === mount && !unsound.has(id) && registry.models.get(model ?? '')?.parts !== undefined,
    );
    if (takes.length === 0) {
      return [[`${path}.service.mount`, `no part goes on mount "${mount}"`]];
    }
    const supports = factory.filter(({ id }) => site.supportedBy.includes(id)).flatMap(({ collision }) => collision);
    const taken: PlacedFitting[] = [];
    const found = takes.flatMap(({ id }): PathIssue[] => {
      const placed = placeFitting(registry, { ...site, part: id });
      taken.push(placed);
      const clear = [...factory, ...offered].find((other) =>
        roomBoxes(other).some((theirs) => roomBoxes(placed).some((mine) => overlaps(mine, theirs))),
      );
      if (clear) {
        return [[path, `"${id}" would overlap "${clear.id}" here`]];
      }
      const bottom = Math.min(...placed.collision.map(({ min }) => min[1]));
      return placed.collision.filter(({ min }) => min[1] === bottom).every((box) => bearsOn(box, supports))
        ? []
        : [[path, `"${id}" would not bear wholly on what this place rests on`]];
    });
    offered.push(...taken);
    return found;
  });
};

/** Whether `lid` reaches above `box` somewhere over its footprint. */
const liesOver = (lid: ModelBox, box: ModelBox): boolean =>
  lid.max[1] > box.max[1] && [0, 2].every((axis) => lid.min[axis]! < box.max[axis]! && lid.max[axis]! > box.min[axis]!);

/** Whether a part's model moves it of its own: what decides, in content and saves alike, what else it may carry. */
export const partMoves = (registry: Registry, part: string): boolean => {
  const model = registry.items.get(part)?.model;
  return model !== undefined && registry.models.get(model)?.motion !== undefined;
};

/** The row of `vehiclePartKinds` that speaks for a part: its capability's, or the one that names none. */
const vehiclePartKind = ({ vehiclePartKinds }: Registry, capabilities: readonly string[]) => {
  const rows = [...vehiclePartKinds.values()];
  return (
    rows.find(({ capability }) => capability !== undefined && capabilities.includes(capability)) ??
    rows.find(({ capability }) => capability === undefined)
  );
};

/** Whether the part moves only with lifting gear: its model's mass is over what its kind's row lets hands take. */
export const needsLiftingGear = (registry: Registry, part: string): boolean => {
  const item = registry.items.get(part)!;
  // What a player offers as a spare need be no vehicle part at all.
  const kind = item.vehicle && vehiclePartKind(registry, item.vehicle.capabilities);
  return kind !== undefined && modelMassKg({ parts: registry.models.get(item.model!)!.parts! }) > kind.handKilograms;
};

/** Two rows of `vehiclePartKinds` that speak for the same parts, of which one would be silently ignored. */
const partKindIssues = ({ vehiclePartKinds }: Registry): VehicleIssue[] => {
  const seen = new Set<string | undefined>();
  return [...vehiclePartKinds.values()].flatMap(({ id, capability }): VehicleIssue[] => {
    if (!seen.has(capability)) {
      seen.add(capability);
      return [];
    }
    const message = 'another row speaks for the same parts';
    return [{ section: 'vehiclePartKinds', id, path: '.capability', message }];
  });
};

/**
 * Parts naming a group no state takes, and states naming one they give no chance. A state may name a group no part is
 * in, since its parts may come from a file or pack that is not loaded.
 */
const stateRowIssues = ({ items, vehicleStates }: Registry): VehicleIssue[] => {
  const states = [...vehicleStates.values()];
  const taken = new Set(states.flatMap((state) => Object.keys(state.groups)));
  const ungrouped = [...items.values()].flatMap(({ id, vehicle }): VehicleIssue[] =>
    states.length === 0 || vehicle?.group === undefined || taken.has(vehicle.group)
      ? []
      : [{ section: 'items', id, path: '.vehicle.group', message: `no state takes the group "${vehicle.group}"` }],
  );
  const unmoved = states.flatMap((state): VehicleIssue[] =>
    [
      ...state.mustTake.map((group) => ['.mustTake', group] as const),
      ...Object.entries(state.groups).flatMap(([group, { openWhenGone = [] }]) =>
        openWhenGone.map((other) => [`.groups.${group}.openWhenGone`, other] as const),
      ),
    ].flatMap(([path, group]) =>
      Object.hasOwn(state.groups, group)
        ? []
        : [{ section: 'vehicleStates', id: state.id, path, message: `"${group}" is no group of this state` }],
    ),
  );
  // A group a state must take is one it can lose, so that what any draw could take is every group with a chance.
  const kept = states.flatMap((state): VehicleIssue[] =>
    state.mustTake
      .filter((group) => state.groups[group]?.gone === 0)
      .map((group) => ({
        section: 'vehicleStates',
        id: state.id,
        path: '.mustTake',
        message: `"${group}" must lose a part and has no chance of being gone`,
      })),
  );
  return [...ungrouped, ...unmoved, ...kept];
};

/**
 * Parts of a kind some row names whose work is not written, or which something holds down for good: what rests on a
 * part comes off first, and so does a cover over it that doesn't open, so each of those needs work too and none may
 * wait on the part itself. A part of the drive that no row names is refused as well. Weight is no matter here: a part
 * too heavy for hands still has its work written.
 */
const partWorkIssues = (registry: Registry, fittings: readonly VehicleFittingDef[]): PathIssue[] => {
  const kinds = new Set([...registry.vehiclePartKinds.values()].flatMap(({ capability }) => capability ?? []));
  // The work is the site's: a part on a blueprint's own site is taken off by no service its item names.
  const worked = ({ service }: VehicleFittingDef): boolean => service !== undefined;
  const comesOffFirst = ({ id, behind }: VehicleFittingDef): VehicleFittingDef[] =>
    fittings.filter(
      (other) =>
        other.supportedBy.includes(id) || (other.id === behind && !registry.items.get(other.part)?.vehicle?.opening),
    );
  const free = new Set<string>();
  /** The part that holds `fitting` on for good: one with no work, or one that waits on a part that waits on it. */
  const holderOf = (fitting: VehicleFittingDef, waiting: Set<string>): VehicleFittingDef | undefined => {
    if (free.has(fitting.id)) {
      return undefined;
    }
    waiting.add(fitting.id);
    let holder: VehicleFittingDef | undefined;
    for (const first of comesOffFirst(fitting)) {
      if (worked(first)) {
        holder ??= waiting.has(first.id) ? fitting : holderOf(first, waiting);
      } else {
        holder ??= first;
      }
    }
    waiting.delete(fitting.id);
    if (!holder) {
      free.add(fitting.id);
    }
    return holder;
  };
  const capabilitiesOf = ({ part }: VehicleFittingDef) => registry.items.get(part)?.vehicle?.capabilities ?? [];
  // The part that provides a wheel's site is its strut or axle whether or not its item says so, so one that names no
  // kind is refused too. The one part that rests on nothing is the body itself, which may carry its own wheels.
  const onlyRoot = fittings.filter(({ supportedBy }) => supportedBy.length === 0).length === 1;
  const carriesWheel = ({ id, part, supportedBy }: VehicleFittingDef): boolean =>
    !(onlyRoot && supportedBy.length === 0) &&
    fittings.some(
      (other) =>
        other.supportedBy.includes(id) &&
        capabilitiesOf(other).includes('wheel') &&
        other.site !== undefined &&
        registry.items.get(other.site.provider)?.vehicle !== undefined &&
        standsIn(registry, other.site, part),
    );
  const drives = ({ part, drive }: VehicleFittingDef): boolean => {
    const vehicle = registry.items.get(part)?.vehicle;
    return (
      drive !== undefined ||
      vehicle?.engine !== undefined ||
      vehicle?.gearbox !== undefined ||
      vehicle?.finalDrive !== undefined
    );
  };
  return fittings.flatMap((fitting, i): PathIssue[] => {
    const listed = capabilitiesOf(fitting).find((capability) => kinds.has(capability));
    const kind = listed ?? (carriesWheel(fitting) ? 'part that provides a wheel’s place' : undefined);
    if (kind !== undefined && !worked(fitting)) {
      return [[`.fittings[${i}].service`, `the work that takes this ${kind} off is missing`]];
    }
    if (listed === undefined && drives(fitting)) {
      return [[`.fittings[${i}]`, 'a part of the drive needs a kind of work']];
    }
    if (kind === undefined) {
      return [];
    }
    const holder = holderOf(fitting, new Set());
    return holder ? [[`.fittings[${i}]`, `this ${kind} can never come off: "${holder.id}" holds it for good`]] : [];
  });
};

/**
 * Parts without exported physics, a lift rating or, when they open, an opening; pedals and gauge models that cannot
 * move as they work; blueprints with broken references, supports or bracing; parts of a kind with no way off;
 * spinning fittings that cannot roll, cargo spaces off their free floor, and parts inside a cargo space.
 */
export const vehicleContentIssues = (registry: Registry): VehicleIssue[] => {
  const issues: VehicleIssue[] = [];
  const unsound = new Set<string>();
  for (const item of registry.items.values()) {
    const message = item.vehicle && partModelIssue(registry, item.id);
    if (message) {
      issues.push({ section: 'items', id: item.id, path: '.model', message });
    }
    if (item.vehicle && (message || !registry.models.get(item.model!)?.parts)) {
      unsound.add(item.id);
    }
    if (item.vehicle) {
      issues.push(
        ...[
          ...motionIssues(registry, item.id),
          ...chargeIssues(registry, item.id),
          ...partMetadataIssues(item.vehicle, registry),
          ...mountIssues(item.vehicle, registry),
          ...needIssues(registry, item.id, item.vehicle),
          ...cargoContainerIssues(item),
        ].map(([path, problem]) => ({ section: 'items' as const, id: item.id, path, message: problem })),
      );
    }
  }
  issues.push(
    ...gaugeIssues(registry),
    ...mountRoomIssues(registry, unsound),
    ...partKindIssues(registry),
    ...stateRowIssues(registry),
  );
  const cellMetres = claimed(registry.inventory, 'player')?.cellMetres;
  for (const blueprint of registry.vehicleBlueprints.values()) {
    const { id } = blueprint;
    const found = [
      ...blueprintIssues(registry, blueprint, unsound, cellMetres),
      ...partWorkIssues(registry, blueprint.fittings),
    ];
    issues.push(...found.map(([path, message]) => ({ section: 'vehicleBlueprints' as const, id, path, message })));
  }
  return issues;
};

/** One fitting in the vehicle frame, metres: everything its export says, reflected when it is mirrored. */
export interface PlacedFitting {
  readonly id: string;
  readonly part: string;
  readonly capabilities: readonly VehicleCapability[];
  /** Every fitting it rests on. */
  readonly supportedBy: readonly string[];
  readonly massKg: number;
  readonly centreOfMass: Vec3;
  readonly collision: readonly ModelBox[];
  /**
   * The room a reservation marks out (`cargoSpace.ts`, `roomBoxes`). Such a fitting has no model to draw and no
   * collision or pieces, so nothing meets it.
   */
  readonly reserved?: ModelBox;
  /** The convex pieces its export bakes inside `collision`, none for a part exported without them. */
  readonly pieces: readonly ConvexSource[];
  /** Which of `collision` and `pieces`, both listed in model part order, each model part gave. */
  readonly modelParts: readonly ModelPartShape[];
  readonly datums: Readonly<Record<string, Vec3>>;
  /** How it moves from rest to its stop, in the vehicle frame; absent for a fitting that stays put. */
  readonly motion?: Motion;
  /** What its motion shows, such as a needle's speed; absent for a part that shows nothing. */
  readonly indicates?: Indication;
  /** The voxel lattice its drawn collision lies on: planes `grain` metres apart through `origin`. */
  readonly lattice?: { readonly grain: number; readonly origin: Vec3 };
  readonly addon?: NonNullable<NonNullable<ItemDef['vehicle']>['addon']>;
  /** How it couples the wheels resting on it, a bogie's pivot placed in the vehicle frame. */
  readonly suspension?: VehicleSuspension;
  /** How it resists the two wheels resting on it rolling against each other. */
  readonly antiRoll?: VehicleAntiRoll;
  /** How often the body would bounce on the springs under the wheels resting on it. */
  readonly springCyclesPerSimSecond?: number;
  /** How it brakes the wheels resting on it, or the track that runs round it. */
  readonly brake?: VehicleBrake;
  /** How a wheel or a track grips the ground. */
  readonly tyre?: VehicleTyre;
  /**
   * What it gives the drive: an engine's torque, a gearbox's gears, a final drive, how it splits the drive, or a low
   * range.
   */
  readonly engine?: VehicleEngine;
  readonly gearbox?: VehicleGearbox;
  readonly finalDrive?: number;
  readonly split?: VehicleSplit;
  readonly coupled?: boolean;
  readonly lockable?: VehicleLockable;
  readonly lowRange?: number;
  /** Where it takes its drive from. */
  readonly drive?: VehicleDriveLink;
  /** A cargo space's size and pocket. */
  readonly cargo?: {
    readonly cells: CargoCells;
    readonly grid: ReturnType<typeof cargoGrid>;
  };
}

/**
 * A blueprint's fittings placed as authored. It has no mass: what a build weighs depends on what it holds as it stands
 * (`AssembledVehicle`), which a blueprint cannot know.
 */
export interface LoadedVehicle {
  readonly id: string;
  readonly fittings: readonly PlacedFitting[];
}

/** A mass in the vehicle frame: spread over the room it takes, or all at its centre when it takes none. */
export type MassBody = Pick<PlacedFitting, 'massKg' | 'centreOfMass' | 'collision' | 'reserved'>;

/** A build as one rigid body at rest: its fittings and what they hold, in the vehicle frame and metres. */
export interface AssembledVehicle {
  readonly id: string;
  readonly fittings: readonly PlacedFitting[];
  /** What its parts hold and who rides in it, as masses where they lie: `vehicleProjection.ts`, `assembledBuild`. */
  readonly loads: readonly MassBody[];
  readonly massKg: number;
  readonly centreOfMass: Vec3;
  /** The inertia about the centre of mass, on the vehicle's x, y and z axes. */
  readonly inertiaDiagonal: Vec3;
}

const place = ({ at, mirror }: VehicleFittingDef, [x, y, z]: Vec3): Vec3 => [
  mirror ? at[0] - x : at[0] + x,
  at[1] + y,
  at[2] + z,
];

const placeBox = (fitting: VehicleFittingDef, { min, max }: ModelBox): ModelBox => {
  const [a, b] = [place(fitting, min), place(fitting, max)];
  return {
    min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
    max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
  };
};

/** The one grain every part of a model is drawn at, if they share one. */
const sharedGrain = (parts: readonly { readonly voxelGrain?: number | undefined }[]): number | undefined => {
  const [first, ...rest] = parts.map(({ voxelGrain }) => voxelGrain);
  return rest.every((grain) => grain === first) ? first : undefined;
};

type Body = Pick<PlacedFitting, 'centreOfMass' | 'collision' | 'reserved' | 'pieces' | 'modelParts' | 'lattice'>;

/** A piece placed on a fitting: moved to where it is built, and wound the other way where mirroring reflects it. */
const placePiece = (fitting: VehicleFittingDef, source: ConvexSource): ConvexSource =>
  transformSource(source, (vertex) => place(fitting, vertex), fitting.mirror === true);

/** A part's exported body, placed: its parts' collision, mass centre and the lattice they are drawn on. */
const partBody = (fitting: VehicleFittingDef, named: Readonly<ModelParts>): Body => {
  const parts = Object.values(named);
  const grain = sharedGrain(parts);
  return {
    centreOfMass:
      parts.length > 0
        ? massCentre(parts.map((part) => ({ ...part, centreOfMass: place(fitting, part.centreOfMass) })))
        : place(fitting, [0, 0, 0]),
    collision: parts.flatMap((part) => (part.collision ?? []).map((box) => placeBox(fitting, box))),
    pieces: parts.flatMap((part) => piecesOf(part).map((piece) => placePiece(fitting, piece))),
    modelParts: modelPartShapes(named),
    ...(grain === undefined ? {} : { lattice: { grain, origin: fitting.at } }),
  };
};

/**
 * A fitted cargo space is a reservation: its cells, standing on `at` and centred over it, and nothing of its one-cell
 * model, which only a loose one shows. `cargoSpace.ts` snaps that block onto its load floor's lattice.
 */
const cargoBody = (registry: Registry, fitting: VehicleFittingDef, [x, y, z]: CargoCells): Body => {
  const cell = claimed(registry.inventory, 'player')?.cellMetres;
  if (cell === undefined) {
    throw new Error(`Fitting ${fitting.id} is a cargo space, which needs the inventory cell size`);
  }
  return {
    centreOfMass: place(fitting, [0, (y * cell) / 2, 0]),
    collision: [],
    reserved: placeBox(fitting, {
      min: [(-x * cell) / 2, 0, (-z * cell) / 2],
      max: [(x * cell) / 2, y * cell, (z * cell) / 2],
    }),
    pieces: [],
    modelParts: [],
  };
};

/** A part's motion in the vehicle frame: reflected when the fitting is mirrored, then moved to where it stands. */
const placeMotion = (fitting: VehicleFittingDef, motion: Motion): Motion =>
  transformMotion(motion, { ...(fitting.mirror ? reflection(0) : IDENTITY_RIGID), shift: fitting.at });

const placeSuspension = (fitting: VehicleFittingDef, suspension: VehicleSuspension): VehicleSuspension =>
  suspension.kind === 'bogie' ? { ...suspension, pivot: [...place(fitting, suspension.pivot)] } : suspension;

/** The drive data a part brings and the link its fitting gives it, left off where there is none. */
const placeDrive = (
  {
    engine,
    gearbox,
    finalDrive,
    split,
    coupled,
    lockable,
    lowRange,
  }: Pick<
    NonNullable<ItemDef['vehicle']>,
    'engine' | 'gearbox' | 'finalDrive' | 'split' | 'coupled' | 'lockable' | 'lowRange'
  >,
  { drive }: VehicleFittingDef,
): Pick<
  PlacedFitting,
  'engine' | 'gearbox' | 'finalDrive' | 'split' | 'coupled' | 'lockable' | 'lowRange' | 'drive'
> => ({
  ...(engine ? { engine } : {}),
  ...(gearbox ? { gearbox } : {}),
  ...(finalDrive === undefined ? {} : { finalDrive }),
  ...(split ? { split } : {}),
  ...(coupled ? { coupled } : {}),
  ...(lockable ? { lockable } : {}),
  ...(lowRange === undefined ? {} : { lowRange }),
  ...(drive ? { drive } : {}),
});

/** What a placed fitting says of how the wheels resting on it hang. */
const placeSprung = (
  { suspension, antiRoll, springCyclesPerSimSecond }: NonNullable<ItemDef['vehicle']>,
  fitting: VehicleFittingDef,
) => ({
  ...(suspension ? { suspension: placeSuspension(fitting, suspension) } : {}),
  ...(antiRoll ? { antiRoll } : {}),
  ...(springCyclesPerSimSecond === undefined ? {} : { springCyclesPerSimSecond }),
});

/** Places a fitting of validated content; mass and centre come only from the part's export. */
export const placeFitting = (registry: Registry, fitting: VehicleFittingDef): PlacedFitting => {
  const item = registry.items.get(fitting.part);
  const model = item?.model === undefined ? undefined : registry.models.get(item.model);
  if (!(item?.vehicle && model?.parts)) {
    throw new Error(`Fitting ${fitting.id} names ${fitting.part}, which is not a loaded vehicle part`);
  }
  const space = item.vehicle.cargoSpace;
  const cells = space && fitting.cargo;
  const grow = ([x, y, z]: Vec3): Vec3 => (cells ? [x * cells[0], y * cells[1], z * cells[2]] : [x, y, z]);
  return {
    id: fitting.id,
    part: fitting.part,
    capabilities: item.vehicle.capabilities,
    ...(item.vehicle.addon ? { addon: item.vehicle.addon } : {}),
    ...placeSprung(item.vehicle, fitting),
    ...(item.vehicle.brake ? { brake: item.vehicle.brake } : {}),
    ...(item.vehicle.tyre ? { tyre: item.vehicle.tyre } : {}),
    ...placeDrive(item.vehicle, fitting),
    supportedBy: fitting.supportedBy,
    massKg: modelMassKg({ parts: model.parts }),
    ...(cells ? cargoBody(registry, fitting, cells) : partBody(fitting, model.parts)),
    datums: Object.fromEntries(
      Object.entries(model.anchors ?? {}).map(([id, point]) => [id, place(fitting, grow(point))]),
    ),
    ...(model.motion ? { motion: placeMotion(fitting, model.motion) } : {}),
    ...(model.indicates ? { indicates: model.indicates } : {}),
    ...(cells && space ? { cargo: { cells, grid: cargoGrid(cells, space) } } : {}),
  };
};

export interface LegalAddonPlacements {
  readonly support: string;
  readonly cells: readonly VehicleWorkPlacement[];
}

export const legalAddonPlacements = (
  registry: Registry,
  item: Item,
  vehicle: Pick<VehicleInstance, 'fittings'>,
): LegalAddonPlacements[] => {
  const part = registry.items.get(item.type)?.vehicle;
  if (!part?.addon || (part.cargoSpace && !item.cargo)) {
    return [];
  }
  const cell = claimed(registry.inventory, 'player')!.cellMetres;
  const prototype = placeFitting(registry, {
    id: `addon:${item.uid}`,
    part: item.type,
    at: [0, 0, 0],
    supportedBy: [],
    ...(item.cargo ? { cargo: [...item.cargo] } : {}),
  });
  const min = [0, 1, 2].map((axis) => Math.min(...roomBoxes(prototype).map((box) => box.min[axis]!)));
  const present = vehicle.fittings
    .filter((fitting) => fitting.item.uid !== item.uid)
    .map((fitting) =>
      placeFitting(registry, {
        id: fitting.id,
        at: fitting.at,
        mirror: fitting.mirror,
        supportedBy: fitting.supportedBy,
        part: fitting.item.type,
        ...(fitting.item.cargo ? { cargo: [...fitting.item.cargo] } : {}),
      }),
    );
  return present.flatMap(({ id }) => {
    const floor = placementRegion(present, id, cell, prototype.addon!);
    if (!floor) {
      return [];
    }
    const cells: VehicleWorkPlacement[] = [];
    for (const key of floor.clearance.keys()) {
      const [i, k] = key.split(',').map(Number) as [number, number];
      const at: [number, number, number] = [0, 0, 0];
      at[floor.face.normal] = floor.plane - min[floor.face.normal]!;
      at[floor.face.tangents[0]] = i * cell - min[floor.face.tangents[0]]!;
      at[floor.face.tangents[1]] = k * cell - min[floor.face.tangents[1]]!;
      const placement: VehicleWorkPlacement = { at, supportedBy: [id] };
      const candidate = placeFitting(registry, {
        id: prototype.id,
        part: item.type,
        ...placement,
        ...(item.cargo ? { cargo: [...item.cargo] } : {}),
      });
      if (!fitIssue(present, candidate, cell)) {
        cells.push(placement);
      }
    }
    return [{ support: id, cells }];
  });
};

const volume = ({ min, max }: ModelBox): number => (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);

const boxCentre = ({ min, max }: ModelBox): Vec3 => [
  (min[0] + max[0]) / 2,
  (min[1] + max[1]) / 2,
  (min[2] + max[2]) / 2,
];

const boxSize = ({ min, max }: ModelBox): Vec3 => [max[0] - min[0], max[1] - min[1], max[2] - min[2]];

/** A mass filling a box of `size` evenly, `offset` from the centre of mass, as its inertia contribution. */
const addInertia = (inertia: [number, number, number], mass: number, size: Vec3, offset: Vec3) => {
  for (const axis of [0, 1, 2] as const) {
    const [a, b] = [(axis + 1) % 3, (axis + 2) % 3] as const;
    inertia[axis] +=
      (mass / 12) * (size[a]! * size[a]! + size[b]! * size[b]!) +
      mass * (offset[a]! * offset[a]! + offset[b]! * offset[b]!);
  }
};

const offsetFrom = (point: Vec3, centre: Vec3): Vec3 => [
  point[0] - centre[0],
  point[1] - centre[1],
  point[2] - centre[2],
];

/** Each body's mass is spread over its own room by volume, or sits at its own centre when it takes none. */
const inertiaOf = (bodies: readonly MassBody[], centre: Vec3): Vec3 => {
  const inertia: [number, number, number] = [0, 0, 0];
  for (const body of bodies) {
    const room = roomBoxes(body);
    const total = room.reduce((sum, box) => sum + volume(box), 0);
    if (total === 0) {
      addInertia(inertia, body.massKg, [0, 0, 0], offsetFrom(body.centreOfMass, centre));
      continue;
    }
    for (const box of room) {
      addInertia(inertia, (body.massKg * volume(box)) / total, boxSize(box), offsetFrom(boxCentre(box), centre));
    }
  }
  return inertia;
};

/**
 * A vehicle of these placed fittings, such as a blueprint with some of its fittings taken off, and the `loads` they
 * hold, which weigh where they lie as the fittings do where they stand.
 */
export const assembledVehicle = (
  id: string,
  fittings: readonly PlacedFitting[],
  loads: readonly MassBody[],
): AssembledVehicle => {
  const bodies = [...fittings, ...loads];
  const centreOfMass = massCentre(bodies);
  return {
    id,
    fittings,
    loads,
    massKg: bodies.reduce((sum, { massKg }) => sum + massKg, 0),
    centreOfMass,
    inertiaDiagonal: inertiaOf(bodies, centreOfMass),
  };
};

/** Everything `placeFitting` reads of a fitting, so two that agree on it place alike. */
const placingKey = ({ id, part, at, mirror, supportedBy, drive, cargo }: VehicleFittingDef): string =>
  JSON.stringify([id, part, at, mirror === true, supportedBy, drive ?? null, cargo ?? null]);

/**
 * What a registry's blueprints have been placed as. A world parks the same few blueprints many times over, and
 * validating, resolving and registering each one asks for the same geometry, which is costly to place.
 */
interface FactoryShapes {
  readonly blueprints: WeakMap<object, LoadedVehicle>;
  readonly fittings: Map<string, PlacedFitting>;
}

const factoryShapes = new WeakMap<Registry, FactoryShapes>();

export const loadVehicleBlueprint = (registry: Registry, id: string): LoadedVehicle => {
  const blueprint = registry.vehicleBlueprints.get(id);
  if (!blueprint) {
    throw new Error(`No vehicle blueprint ${id}`);
  }
  let shapes = factoryShapes.get(registry);
  if (!shapes) {
    shapes = { blueprints: new WeakMap(), fittings: new Map() };
    factoryShapes.set(registry, shapes);
  }
  let loaded = shapes.blueprints.get(blueprint);
  if (!loaded) {
    loaded = {
      id,
      fittings: blueprint.fittings.map((fitting) => {
        const placed = placeFitting(registry, fitting);
        shapes.fittings.set(placingKey(fitting), placed);
        return placed;
      }),
    };
    shapes.blueprints.set(blueprint, loaded);
  }
  return loaded;
};

/**
 * `placeFitting` for a fitting of a live build: one still as a blueprint has it shares that blueprint's placed
 * geometry, and a refitted or changed one is placed afresh and not kept.
 */
export const placedAsBuilt = (registry: Registry, fitting: VehicleFittingDef): PlacedFitting =>
  factoryShapes.get(registry)?.fittings.get(placingKey(fitting)) ?? placeFitting(registry, fitting);

/** A part rolls on its lowest point, so its axle's height above it is the radius at which the rim keeps ground speed. */
export const rollingRadius = (at: VehicleFittingDef['at'], collision: PlacedFitting['collision']): number =>
  at[1] - Math.min(...collision.map((box) => box.min[1]));

/** A fitting as the support graph sees it: blueprint fittings and saved builds alike. */
interface Supported {
  readonly id: string;
  /** Every fitting it rests on. */
  readonly supportedBy: readonly string[];
}

const fittingById = <F extends Supported>(fittings: readonly F[]): ReadonlyMap<string, F> =>
  new Map(fittings.map((fitting) => [fitting.id, fitting]));

/** `taken` and all that goes with it: every fitting with a support that goes. */
export const fallenWith = (fittings: readonly Supported[], taken: readonly string[]): ReadonlySet<string> => {
  const gone = new Set(taken);
  for (let grew = true; grew; ) {
    const before = gone.size;
    for (const { id, supportedBy } of fittings) {
      if (supportedBy.some((support) => gone.has(support))) {
        gone.add(id);
      }
    }
    grew = gone.size > before;
  }
  return gone;
};

/** Fittings resting on something that isn't there, and support cycles. */
export const supportProblems = (fittings: readonly Supported[]): readonly string[] => {
  const byId = fittingById(fittings);
  const problems: string[] = [];
  for (const fitting of fittings) {
    for (const support of fitting.supportedBy) {
      if (!byId.has(support)) {
        problems.push(`${fitting.id} rests on absent ${support}`);
      }
    }
  }
  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (id: string, path: readonly string[]): void => {
    if (done.has(id)) {
      return;
    }
    if (visiting.has(id)) {
      problems.push(`support cycle: ${[...path, id].join(' → ')}`);
      return;
    }
    visiting.add(id);
    for (const support of byId.get(id)?.supportedBy ?? []) {
      visit(support, [...path, id]);
    }
    visiting.delete(id);
    done.add(id);
  };
  for (const fitting of fittings) {
    visit(fitting.id, []);
  }
  return problems;
};
