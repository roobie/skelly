// The shapes of the map content a content source emits, as the game reads them from the compiled JSON.
export type Face = 'n' | 's' | 'e' | 'w';
export type Vec3 = [number, number, number];
export type Tier = `Tier${number}`;

export interface LootContext {
  usage: string[];
  tier: Tier;
  lowerTiers: boolean;
  abundance?: number;
}

interface ItemStack {
  item: string;
  count: number;
}

export interface Boarding {
  type: string;
  side: 'front' | 'back';
}

export interface FurnitureThing {
  furniture: string;
  facing?: Face;
  loot?: string;
  lootUsage?: string[];
  items?: ItemStack[];
  fixed?: boolean;
  boarding?: Boarding;
  spill?: {
    chance: number;
    wear: number;
    radiusMetres: number;
    damagePerSimSecond: number;
    damageKind: string;
    color: string;
    rimColor: string;
    cause: string;
  };
}

interface SpawnThing {
  spawn: string;
  chance: number;
}

interface VehicleThing {
  vehicle: {
    blueprint: string;
    facing: Face;
    state?: string;
  };
}

export type PaletteThing = FurnitureThing | SpawnThing | VehicleThing;

interface PaletteMaterial {
  role: string;
  material: string;
}

export type PaletteEntry = PaletteMaterial | PaletteThing;

// The style and loot context every piece of a building carries.
export interface PieceBase {
  style: string;
  lootContext: LootContext;
}

export interface MapPiece extends PieceBase {
  id: string;
  size: Vec3;
  palette: Record<string, PaletteEntry>;
  layers: string[][];
  ownership: { layers: string[][] };
  anchors: Record<string, never>;
  ports: [];
  aftermath?: string[];
}

interface Choice {
  ref: { kind: 'piece' | 'assembly'; id: string; style?: string };
  weight: number;
}

export interface Slot {
  id: string;
  at: Vec3;
  size: Vec3;
  turn: 0;
  doorway?: true;
  choices: Choice[];
}

interface Anchor {
  kind: 'standing';
  at: Vec3;
}

interface Access {
  ground: string;
  entrance: Vec3;
  storeys: { id: string; floor: number }[];
  stairs: [];
}

export interface MapAssembly {
  id: string;
  size: Vec3;
  lootContext: LootContext;
  slots: Slot[];
  joins: [];
  ports: [];
  anchors: Record<string, Anchor>;
  brief?: string;
  eligibility?: { settlementKinds: string[] };
  access?: Access;
}

export interface MapStyle {
  id: string;
  bindings: Record<string, { role: string; block: string }>;
}

export interface BuildingBrief {
  id: string;
  setting: string;
  tags: string[];
  eligibility: { settlementKinds: string[] };
  storeys: [number, number];
  plot: { along: number; depth: number };
  styles: string[];
  program: Record<string, { purpose: string; serves?: string[]; cellar?: boolean }>;
  references: string[];
  facade: string;
  cover: string;
}

// The fields every brief of a family shares.
export type BriefBase = Pick<BuildingBrief, 'setting' | 'tags' | 'eligibility' | 'storeys'>;
