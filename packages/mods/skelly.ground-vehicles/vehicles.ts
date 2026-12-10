// What every vehicle piece shares. `solidFill` is low enough that a car's low bonnet block stays open,
// so a jump lands on the bonnet, and high enough that the cabin, roof and wheels still block.
import * as landings from '../skelly.audio.impact/landings.ts';

export type Capability =
  | 'electricity'
  | 'light'
  | 'glazing'
  | 'structure'
  | 'wheel'
  | 'seat'
  | 'steering_control'
  | 'protection'
  | 'storage'
  | 'entry'
  | 'steered'
  | 'power'
  | 'transmission'
  | 'fuel'
  | 'stabiliser'
  | 'lift'
  | 'load_floor'
  | 'track';
export type Fuel = 'gasoline' | 'diesel';
export type Vec3 = [number, number, number];

export interface Opening {
  handlingSimSeconds: number;
  openSound: string;
  closeSound: string;
  verbs: { open: string; close: string };
}

interface Level {
  off: number;
  full: number;
}
interface Whine {
  kind: 'gear' | 'turbo';
  gain: Level;
  order?: number;
  hz?: number;
  lagRealSeconds?: number;
  spoolFloor?: number;
}
interface EngineFamily {
  unevenness: { timing: number; gain: number };
  wobble: { timing: number; gain: number; hz: number };
  pulse: {
    attackDegrees: { idle: number; redline: number };
    decayDegrees: { idle: number; redline: number };
    gain: Level;
    lowCutHz: number;
  };
  turbulence: { depth: number; surge: number; surgeRealSeconds: number; hz: number; max: number };
  intake: { gain: Level; hz: number; valveDepth: number };
  mechanical: { gain: Level; hz: number; q: number };
  knock?: { gain: Level; hz: number; q: number; decayDegrees: number };
  overrun: {
    closedThrottle: number;
    airflow: number;
    airflowHz: number;
    tone: number;
    toneOrder: number;
    pops?: { chance: number; thinning: number; gain: number; decayRealSeconds: number };
  };
  pipe: { feedback: number; dampingHz: number; bankLengthMetres: number; mix: number };
  virtualBass: { hz: number; gain: number; drive: number; reach: number };
  subCutHz: number;
  noiseMakeup: number;
  loadExponent: number;
  cabin: { lowpassHz: number; gain: number };
  whines: Whine[];
  inertiaRealSeconds: number;
  firingBanks?: number[];
}
export interface EngineVoice extends EngineFamily {
  cylinders: number;
  level: number;
  pipe: EngineFamily['pipe'] & { lengthsMetres: [number, number] };
  body: { hz: number; q: number; gainDb: number }[];
}
interface Ground {
  gain: number;
  bandHz: number;
  q: number;
  riseHz: number;
  squeal: number;
}
export interface TyreVoice {
  fullSpeedMetresPerSimSecond: number;
  ground: Ground;
  grounds: Record<string, Ground>;
  squeal: { hz: number; q: number; gain: number; onsetSlip: number; fullSlip: number };
}
interface Grip {
  friction: number;
  peakSlip: number;
}
export interface Tyre {
  longitudinal: Grip;
  lateral: Grip;
}
export interface Drive {
  from: string;
  output?: 'front' | 'rear';
}
export interface Service {
  mount: string;
  durationSimSeconds: number;
  qualities: Record<string, number>;
}
export interface Gearbox {
  ratios: number[];
  reverseRatio: number;
  shift: 'manual' | 'automatic';
  shiftSimSeconds?: number;
  slipSimSeconds?: number;
  shiftMargin?: number;
}
export interface EngineData {
  idleRevs: number;
  redlineRevs: number;
  torqueCurve: [number, number][];
  brakingNm: number;
  startSimSeconds: number;
  fuel: Fuel;
}
type SiteNames = Record<string, string | { near: string; far: string }>;

export interface VehicleData {
  drops: Record<string, string>;
  capabilities: Capability[];
  obstruction: { sight: boolean; light: number; sound: boolean; combat: boolean };
  opening?: Opening;
  engineVoice?: EngineVoice;
  tyreVoice?: TyreVoice;
  tyre?: Tyre;
  mount?: string;
  finalDrive?: number;
  sites?: SiteNames;
  antiRoll?: { stiffnessNewtonsPerMetre: number; dampingNewtonSimSecondsPerMetre: number };
  engine?: EngineData;
  gearbox?: Gearbox;
  split?: { front: number; rear: number };
  coupled?: boolean;
  lowRange?: number;
  ratedLoadKg?: number;
  service?: Service;
  addon?: { requires: string; openClearanceCells?: number };
  cargoSpace?: { handlingSimSeconds: number; wideReason: string };
  suspension?: { kind: 'solid'; articulationMetres: number; springTrackMetres: number };
}

export interface Vessel {
  capacityMicrolitres: number;
  accepts: Fuel[];
  initialContents: { kind: 'empty' };
}

export interface VehiclePart {
  id: string;
  name: string;
  category: 'misc';
  model: string;
  size: [number, number];
  vehicle: VehicleData;
  description?: string;
  vessel?: Vessel;
}

export interface Fitting {
  id: string;
  part: string;
  at: number[];
  supportedBy: string[];
  service?: Service;
  site?: { provider: string; key: string; position?: 'near' | 'far' };
  mirror?: boolean;
  spin?: boolean;
  finish?: string;
  cargo?: Vec3;
  drive?: Drive;
}

// A released site as the placements file gives it: its id, its part and its place, with whatever else the release adds.
export interface ReleasedSite {
  id: string;
  part: string;
  at: number[];
  [field: string]: unknown;
}

export interface ReleasedFitting extends ReleasedSite {
  supportedBy: string[];
  finish: string;
  spin?: boolean;
  stowed?: Record<string, string>;
  drive?: Drive;
}

// A released vehicle's sites come from the release, so a pin bump moves its parts; only what holds each part up, its
// finish and which sites spin are authored here. A site's near and far twins and its numbered row share a stem, and a
// support named by stem resolves to the fitting's own twin and row, its row alone or its side alone, whichever the
// release has, so a road wheel rests on its own road arm or axle and a side plate on its own hull side without a
// support per site. A stem the release has only as a numbered row the fitting is not in resolves to that whole row on
// the fitting's side, so a track rests on every road wheel it wraps however many the release gives it.
function siteName(id: string) {
  const words = id.split('_');
  const sided = ['near', 'far'].includes(words[words.length - 1]);
  const unsided = sided ? words.slice(0, -1) : words;
  const last = unsided[unsided.length - 1];
  const numbered = unsided.length > 1 && [...last].every((c) => '0123456789'.includes(c));
  const stem = (numbered ? unsided.slice(0, -1) : unsided).join('_');
  return {
    stem,
    suffix: id.slice(stem.length),
    row: numbered ? '_' + last : '',
    side: sided ? '_' + words[words.length - 1] : '',
  };
}

export const solidFill = 0.4;
// A body's half-metre sky cells are mostly air between thin panels, so a cell stops only part of the sky light:
// the ground under a car and its cabin read shaded, not enclosed. Not part of the output, since placed vehicles extend
// the lib object and a part's shade is not theirs to carry.
export const bodyShade = 0.35;
// `packages/engine/src/core/inventoryScale.ts`, `PILE_GRID`. A body panel is larger than a floor pile; the cap costs
// nothing until a carrying design gives oversized parts their own class.
export const pileSize: [number, number] = [12, 6];

// How each family of moving part is opened by hand. A part names its family rather than its own timing and sounds,
// so every door handles alike and one change retunes them all; a part unlike its family authors its own.
export const opens = {
  door: {
    handlingSimSeconds: 0.6,
    openSound: 'vehicle_door_open',
    closeSound: 'vehicle_door_close',
    verbs: { open: 'Open', close: 'Shut' },
  },
  // A bonnet, tailgate or boot lid is lifted on its hinge and dropped shut.
  lid: {
    handlingSimSeconds: 0.8,
    openSound: 'vehicle_lid_open',
    closeSound: 'vehicle_lid_close',
    verbs: { open: 'Lift', close: 'Drop' },
  },
  // An armoured hatch or ramp is heavy plate, slower to swing than a road car's door.
  hatch: {
    handlingSimSeconds: 1.2,
    openSound: 'vehicle_hatch_open',
    closeSound: 'vehicle_hatch_close',
    verbs: { open: 'Open', close: 'Close' },
  },
  // A locker's roller shutter is a light panel rolled up into its head and pulled down shut, so it sounds a lid's
  // weight.
  shutter: {
    handlingSimSeconds: 1,
    openSound: 'vehicle_lid_open',
    closeSound: 'vehicle_lid_close',
    verbs: { open: 'Raise', close: 'Lower' },
  },
} satisfies Record<string, Opening>;

// How the engines and tyres of a family sound; a part names its family, so every engine of a class sounds alike and one
// change retunes them all, and a part unlike its family authors its own. A part with none is silent; see
// `packages/engine/src/core/schema/vehicleVoices.ts`, `EngineVoiceSchema`. The resonances are fixed pipes and a body,
// sized by the engine, so a bigger engine reads bigger at any revs; only the pulses follow the revs.
// The four-stroke family a part belongs to: how a cylinder's pulse is shaped and what rattles beside it.
const petrol: EngineFamily = {
  unevenness: { timing: 0.04, gain: 0.05 },
  wobble: { timing: 0.03, gain: 0.06, hz: 20 },
  pulse: {
    attackDegrees: { idle: 3, redline: 14 },
    decayDegrees: { idle: 16, redline: 70 },
    gain: { off: 0.35, full: 1 },
    lowCutHz: 55,
  },
  turbulence: { depth: 0.4, surge: 3, surgeRealSeconds: 0.3, hz: 2000, max: 1.5 },
  intake: { gain: { off: 0.04, full: 0.18 }, hz: 900, valveDepth: 0.6 },
  mechanical: { gain: { off: 0.05, full: 0.02 }, hz: 2500, q: 1.2 },
  overrun: {
    closedThrottle: 0.1,
    airflow: 0.06,
    airflowHz: 700,
    tone: 0.04,
    toneOrder: 1.5,
    pops: { chance: 0.15, thinning: 0.6, gain: 0.6, decayRealSeconds: 0.004 },
  },
  pipe: { feedback: 0.5, dampingHz: 700, bankLengthMetres: 0.4, mix: 0.7 },
  virtualBass: { hz: 120, gain: 0.6, drive: 4, reach: 4 },
  subCutHz: 28,
  noiseMakeup: 3,
  loadExponent: 0.7,
  cabin: { lowpassHz: 1800, gain: 0.9 },
  whines: [],
  inertiaRealSeconds: 0.1,
};
// A diesel's pulse is sharper and rattles more, with a knock on each firing, and its flywheel is heavier.
const diesel: EngineFamily = {
  ...petrol,
  unevenness: { timing: 0.07, gain: 0.1 },
  wobble: { timing: 0.05, gain: 0.1, hz: 20 },
  pulse: {
    attackDegrees: { idle: 2, redline: 8 },
    decayDegrees: { idle: 12, redline: 50 },
    gain: { off: 0.3, full: 1 },
    lowCutHz: 50,
  },
  mechanical: { gain: { off: 0.025, full: 0.03 }, hz: 1800, q: 0.9 },
  knock: { gain: { off: 0.25, full: 0.3 }, hz: 600, q: 0.8, decayDegrees: 10 },
  overrun: { closedThrottle: 0.1, airflow: 0.08, airflowHz: 500, tone: 0.05, toneOrder: 1.5 },
  pipe: { feedback: 0.55, dampingHz: 450, bankLengthMetres: 0.6, mix: 0.7 },
  virtualBass: { hz: 90, gain: 0.5, drive: 4, reach: 4 },
  cabin: { lowpassHz: 1200, gain: 0.55 },
  inertiaRealSeconds: 0.3,
};
// A V8 with its banks crossed fires them in an uneven order, which is its burble.
const crossPlane = { firingBanks: [0, 0, 1, 0, 1, 1, 0, 1] };
// An engine is authored by its displacement in litres and its family. A bigger engine is louder, and its pipes and
// body ring lower and wider, so a mod sets one number to size a voice.
function engine(
  litres: number,
  cylinders: number,
  family: EngineFamily,
  extra: Partial<Omit<EngineFamily, 'pipe'>> = {},
): EngineVoice {
  const pipeMetres = 1.2 + 0.12 * litres;
  const bodyHz = 90 + 120 / litres;
  return {
    ...family,
    cylinders,
    level: Math.min(0.5, 0.18 + 0.03 * litres),
    pipe: { ...family.pipe, lengthsMetres: [pipeMetres, pipeMetres * 0.68] },
    body: [
      { hz: bodyHz, q: Math.max(0.8, 4 - litres / 3), gainDb: Math.min(6, 3 + litres / 4) },
      { hz: bodyHz * 1.6, q: Math.max(1, 5 - litres / 2), gainDb: 3 },
    ],
    ...extra,
  };
}
// A tyre reads as a rumble that deepens with weight, and a loose ground is lower still. The grounds are named by the
// footstep event of their block, and a ground not named sounds as the road does.
const ground = (gain: number, bandHz: number, q: number, riseHz: number, squeal: number): Ground => ({
  gain,
  bandHz,
  q,
  riseHz,
  squeal,
});
export const voices = {
  engines: {
    petrolSmall: engine(1.2, 4, petrol),
    petrolFour: engine(2, 4, petrol),
    petrolV8: engine(5.7, 8, petrol, { ...crossPlane, inertiaRealSeconds: 0.18 }),
    dieselSix: engine(7, 6, diesel, {
      whines: [{ kind: 'gear', gain: { off: 0.01, full: 0.03 }, order: 14 }],
    }),
    // The truck's engine: a big cross-plane diesel with a gearbox's whine and a turbo's whistle on top.
    dieselV8: engine(12, 8, diesel, {
      ...crossPlane,
      inertiaRealSeconds: 0.45,
      whines: [
        { kind: 'gear', gain: { off: 0.005, full: 0.02 }, order: 18 },
        { kind: 'turbo', gain: { off: 0, full: 0.02 }, hz: 2200, lagRealSeconds: 1.2, spoolFloor: 0.15 },
      ],
    }),
  },
  tyres: {
    road: {
      fullSpeedMetresPerSimSecond: 25,
      ground: ground(0.5, 300, 0.7, 150, 1),
      grounds: {
        footstep_grass: ground(0.5, 200, 0.6, 120, 0.15),
        footstep_leaves: ground(0.45, 250, 0.6, 120, 0.1),
        footstep_mud: ground(0.6, 130, 0.6, 80, 0.05),
        footstep_sand: ground(0.55, 180, 0.5, 100, 0),
        footstep_wood: ground(0.45, 500, 0.7, 250, 0.5),
      },
      squeal: { hz: 1100, q: 14, gain: 0.45, onsetSlip: 0.3, fullSlip: 0.7 },
    },
    // A heavy, knobbly tyre runs lower and reaches its full rumble at a lower speed.
    heavy: {
      fullSpeedMetresPerSimSecond: 18,
      ground: ground(0.7, 160, 0.6, 90, 0.7),
      grounds: {
        footstep_grass: ground(0.65, 130, 0.6, 70, 0.1),
        footstep_leaves: ground(0.6, 150, 0.6, 70, 0.08),
        footstep_mud: ground(0.8, 90, 0.6, 60, 0.03),
        footstep_sand: ground(0.7, 110, 0.5, 70, 0),
        footstep_wood: ground(0.6, 300, 0.7, 150, 0.4),
      },
      squeal: { hz: 800, q: 12, gain: 0.4, onsetSlip: 0.35, fullSlip: 0.75 },
    },
  } satisfies Record<string, TyreVoice>,
};

// How a family of tyre grips (`packages/engine/src/core/schema/items.ts`, `VehicleTyreSchema`): the friction each
// direction peaks at as a multiple of the load, and the slip it peaks at. A wheel names its family rather than its own
// figures, so one change retunes them all; a part unlike its family authors its own.
export const tyres = {
  road: { longitudinal: { friction: 1.05, peakSlip: 0.12 }, lateral: { friction: 0.95, peakSlip: 0.14 } },
  allTerrain: { longitudinal: { friction: 0.8, peakSlip: 0.14 }, lateral: { friction: 0.75, peakSlip: 0.18 } },
  heavy: { longitudinal: { friction: 0.75, peakSlip: 0.12 }, lateral: { friction: 0.7, peakSlip: 0.16 } },
  // A track grips along its run as well as a tyre, and scrubs across it far more freely, which is how a build turns on it.
  track: { longitudinal: { friction: 1.0, peakSlip: 0.1 }, lateral: { friction: 0.5, peakSlip: 0.3 } },
} satisfies Record<string, Tyre>;

// A part with more vehicle data merged into its own, as Jsonnet's `vehicle+:` does.
export const withVehicle = (item: VehiclePart, vehicle: Partial<VehicleData>): VehiclePart => ({
  ...item,
  vehicle: { ...item.vehicle, ...vehicle },
});
// The part a tyre family gives to a wheel or track.
export const tyred = (item: VehiclePart, tyre: Tyre): VehiclePart => withVehicle(item, { tyre });

// A fuel tank holds what real vehicles of its class hold, in whole litres; the voxel tank models are smaller than real
// tanks, so their volume is not the measure. It takes the one fuel its vehicle's engine burns, and leaves the factory
// empty; a placement fills it.
export const fuelTank = (litres: number, fuel: Fuel): { vessel: Vessel } => ({
  vessel: { capacityMicrolitres: litres * 1_000_000, accepts: [fuel], initialContents: { kind: 'empty' } },
});

// A hand-authored build's drive links: fittings by id, each taking its drive from the fitting (and output) `links`
// names. A fitting not named takes none.
export const linked = (fittings: Fitting[], links: Record<string, string | Drive>): Fitting[] =>
  fittings.map((fitting) => {
    if (!Object.hasOwn(links, fitting.id)) return fitting;
    const link = links[fitting.id];
    return { ...fitting, drive: typeof link === 'string' ? { from: link } : link };
  });

export interface PartOptions {
  description?: string;
  opening?: Opening;
  engineVoice?: EngineVoice;
  tyreVoice?: TyreVoice;
}

// A vehicle part: an item whose exported model carries its physics. A part whose model moves names how it opens
// (`opens`); content validation refuses one that moves without it.
export function part(
  id: string,
  name: string,
  size: [number, number],
  capabilities: Capability[],
  options: PartOptions = {},
): VehiclePart {
  const glazed = capabilities.includes('glazing');
  return {
    id,
    name,
    category: 'misc',
    model: id,
    size,
    vehicle: {
      drops: { default: 'item_drop_wood', ...landings.on('metal') },
      capabilities,
      obstruction: {
        // Glazing retains body collision but admits sight and light.
        sight: !glazed,
        light: glazed ? 0 : bodyShade,
        // Sound and combat remain explicit rather than inferred from a part name or model.
        sound: true,
        combat: true,
      },
      ...(options.opening === undefined ? {} : { opening: options.opening }),
      ...(options.engineVoice === undefined ? {} : { engineVoice: options.engineVoice }),
      ...(options.tyreVoice === undefined ? {} : { tyreVoice: options.tyreVoice }),
    },
    ...(options.description === undefined ? {} : { description: options.description }),
  };
}

// A stowage part's inside is the release's slots, one pocket each, so a pack bump that moves or adds a slot changes
// the container with it. A pocket is named for what its slot seats, by the slot's first word; a word with no name
// stops the compile, so a new kind of slot is named before it ships.
export const stowagePockets = {
  handlingSimSeconds: 0.8,
  names: {
    'hung-tool': 'Tool hook',
    bottle: 'Bottle bay',
    case: 'Case shelf',
    sheet: 'Sheet rack',
    'hose-roll': 'Hose rack',
    bar: 'Bar clip',
    machine: 'Machine bay',
    cone: 'Cone bay',
  } as Record<string, string>,
};

export function stowageContainer(model: { stowage: { slots: { id: string; accepts: string[] }[] } }) {
  const slots = model.stowage.slots;
  const names = stowagePockets.names;
  return {
    maxCount: slots.length,
    pockets: slots.map((slot) => {
      if (!Object.hasOwn(names, slot.accepts[0])) throw new Error(`name the stowage pocket for "${slot.accepts[0]}"`);
      return {
        name: names[slot.accepts[0]],
        layout: 'pile',
        slot: slot.id,
        handlingSimSeconds: stowagePockets.handlingSimSeconds,
      };
    }),
  };
}

export interface ReleasedOptions {
  spins?: string[];
  stowed?: Record<string, Record<string, string>>;
  drives?: Record<string, Drive>;
  parts?: Record<string, string>;
}

// A finish repaints only the materials a model marks paintable, so every site takes it and the models decide. A
// spinning site turns about its axle, the model's x axis through its place, as the vehicle travels. `stowed` is the
// load-out by site stem, slot id to item. `drives` is where a site stem takes its drive from, `{ from: stem, output }`
// (or the id of one site of a numbered row), resolved like a support so a wheel's axle is its own side's and row's.
// `parts` fits another part than the release names at a site id, as a build whose gearbox also divides the drive.
export function releasedFittings(
  sites: ReleasedSite[],
  supports: Record<string, string[]>,
  finish: string,
  { spins = [], stowed = {}, drives = {}, parts = {} }: ReleasedOptions = {},
): ReleasedFitting[] {
  const ids = [...new Set(sites.map((site) => site.id))].sort();
  const idSet = new Set(ids);
  return sites.map((site) => {
    const name = siteName(site.id);
    const driveKey = Object.hasOwn(drives, site.id) ? site.id : name.stem;
    const own = (support: string): string[] => {
      const found = [support + name.suffix, support + name.row, support + name.side].filter((candidate) =>
        idSet.has(candidate),
      );
      const row = ids.filter((id) => siteName(id).stem === support && siteName(id).side === name.side);
      if (found.length > 0) return [found[0]];
      return idSet.has(support) || row.length === 0 ? [support] : row;
    };
    if (!Object.hasOwn(supports, name.stem)) throw new Error('author what holds up the released site ' + site.id);
    // A site's swing says how far a part opens before it touches something, and `rides` names the swinging part a
    // site moves with; Deadvox plays no swing, so the fitting leaves both out rather than carry fields nothing reads.
    // A rider rests on the part it rides instead (its authored support). A stowage site's `stowed` is the release's
    // load-out of its own kit, which this game need not have, so the game authors its own; `behind` stays, since the
    // closure it names keeps the stowage out of reach while shut.
    const { swing: _swing, rides: _rides, stowed: _stowed, ...kept } = site;
    const drive = Object.hasOwn(drives, driveKey) ? drives[driveKey] : undefined;
    return {
      ...kept,
      supportedBy: supports[name.stem].flatMap(own),
      finish,
      ...(Object.hasOwn(parts, site.id) ? { part: parts[site.id] } : {}),
      ...(spins.includes(name.stem) ? { spin: true } : {}),
      ...(Object.hasOwn(stowed, name.stem) ? { stowed: stowed[name.stem] } : {}),
      ...(drive === undefined ? {} : { drive: { ...drive, from: own(drive.from)[0] } }),
    };
  });
}
