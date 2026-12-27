import type { FigureDef, Registry, WearSlot } from '@skelly/engine/content';
import { defOf, type Item } from '@skelly/engine/inventory';
import { type FigureModelEntry, wornFigureEntries, wornFigureFit } from '@skelly/engine/pose';
import type { Vec3 } from '@skelly/engine/world';
import { Group, Mesh, type Object3D } from 'three';
import { type ItemLook, itemLook, itemStateLook } from './itemLook.ts';
import { applyItemStateLook, disposeItemState } from './itemStateLook.ts';
import type { ModelLibrary } from './models.ts';
import type { WornPresentation } from './playerFigure.ts';
import { castsAndReceives } from './shadowFlags.ts';

interface WornEntry {
  owner: Item;
  entry: FigureModelEntry;
  look: ItemLook;
}
interface Attachment {
  group: Group;
  covered: Object3D[];
}

/**
 * Files each node of a figure part's model under `<part>/<name>`, by the model part it is and, for a mesh,
 * by the region (piece) it draws, so a worn model can hide either.
 */
export const registerBaseParts = (baseParts: Map<string, Object3D[]>, part: string, scene: Object3D): void => {
  const file = (name: unknown, node: Object3D): void => {
    if (typeof name === 'string') {
      const key = `${part}/${name}`;
      const nodes = baseParts.get(key);
      if (nodes) {
        nodes.push(node);
      } else {
        baseParts.set(key, [node]);
      }
    }
  };
  scene.traverse((node) => {
    file(node.userData.part, node);
    if (node instanceof Mesh) {
      file(node.geometry.userData.piece, node);
    }
  });
};

// A self-model entry draws the item's whole look; any other entry draws its model alone.
export const wornEntries = (registry: Registry, item: Item, fit: string | undefined): WornEntry[] =>
  wornFigureEntries(registry, item, fit).map(({ owner, entry }) => {
    const state = itemStateLook(registry, owner, entry.model);
    const look = (entry.model === defOf(registry, owner.type).model && itemLook(registry, owner)) || {
      model: entry.model,
      slots: [],
      hidden: [],
      state,
      key: JSON.stringify([entry.model, state]),
    };
    return { owner, entry, look };
  });

/** The models a worn entry draws. */
export const drawnModels = ({ look }: WornEntry): string[] => [
  look.model,
  ...look.slots.flatMap((fitted) => fitted.model ?? []),
];

export const wornPart = (models: Pick<ModelLibrary, 'partLook'>, look: ItemLook, registry: Registry) => {
  const model = models.partLook(look);
  if (model) {
    applyItemStateLook(model, look, registry);
  }
  return model;
};

/** Every model the items in `worn` draw on a figure, so a drawing of them can wait for exactly those. */
export const wornModelIds = (registry: Registry, worn: WornPresentation['worn']): string[] => {
  const fit = wornFigureFit(registry, worn);
  return Object.values(worn).flatMap((item) =>
    item ? wornEntries(registry, item, fit).flatMap((entry) => drawnModels(entry)) : [],
  );
};

export class WornModels {
  private readonly figure: FigureDef;
  private readonly models: ModelLibrary;
  private readonly frames: ReadonlyMap<string, Group>;
  private readonly baseParts: ReadonlyMap<string, readonly Object3D[]>;
  private readonly attachments = new Map<WearSlot, { item: Item; key: string; groups: Attachment[] }>();

  constructor(
    figure: FigureDef,
    models: ModelLibrary,
    frames: ReadonlyMap<string, Group>,
    baseParts: ReadonlyMap<string, readonly Object3D[]>,
  ) {
    this.figure = figure;
    this.models = models;
    this.frames = frames;
    this.baseParts = baseParts;
  }

  sync(source?: WornPresentation): void {
    const fit = source && wornFigureFit(source.registry, source.worn);
    const worn = source?.worn ?? {};
    const slots = new Set([...this.attachments.keys(), ...Object.keys(worn)]);
    for (const slot of slots) {
      const item = Object.hasOwn(worn, slot) ? worn[slot] : undefined;
      const entries = item ? wornEntries(source!.registry, item, fit) : [];
      const available = entries.filter(({ entry }) => this.frames.has(entry.frame));
      const key = JSON.stringify(
        available.map((drawn) => [
          drawn.owner.uid,
          drawn.owner.type,
          drawn.entry,
          drawn.look.key,
          drawnModels(drawn).map((id) => this.models.has(id)),
        ]),
      );
      const previous = this.attachments.get(slot);
      if (previous && previous.item === item && previous.key === key && previous.groups.length === available.length) {
        continue;
      }
      this.detach(slot);
      if (!item || available.length === 0) {
        continue;
      }
      this.attachAll(slot, { item, key }, available, source!.registry);
    }
    this.syncCoverage();
  }

  /** Recorded as each is attached, so a failure part-way leaves nothing that a later detach cannot release. */
  private attachAll(
    slot: WearSlot,
    { item, key }: { readonly item: Item; readonly key: string },
    entries: readonly WornEntry[],
    registry: Registry,
  ): void {
    const groups: Attachment[] = [];
    this.attachments.set(slot, { item, key, groups });
    for (const entry of entries) {
      const attachment = this.attach(slot, entry, registry);
      if (attachment) {
        groups.push(attachment);
      }
    }
  }

  private detach(slot: WearSlot): void {
    for (const { group } of this.attachments.get(slot)?.groups ?? []) {
      disposeItemState(group);
      group.removeFromParent();
    }
    this.attachments.delete(slot);
  }

  private syncCoverage(): void {
    for (const nodes of this.baseParts.values()) {
      for (const node of nodes) {
        node.visible = true;
      }
    }
    for (const { groups } of this.attachments.values()) {
      for (const { covered } of groups) {
        for (const node of covered) {
          node.visible = false;
        }
      }
    }
  }

  clear(): void {
    this.sync();
  }

  groupsOf(slot: WearSlot): readonly Group[] {
    return this.attachments.get(slot)?.groups.map(({ group }) => group) ?? [];
  }

  modelOf(item: Item): Group | undefined {
    const contains = (candidate: Item): boolean =>
      candidate === item ||
      Object.values(candidate.slots ?? {}).some((child) => child !== undefined && contains(child));
    return [...this.attachments.values()].find((entry) => contains(entry.item))?.groups[0]?.group;
  }

  private attach(slot: WearSlot, { entry, look }: WornEntry, registry: Registry): Attachment | undefined {
    const frame = this.frames.get(entry.frame);
    const model = frame && wornPart(this.models, look, registry);
    if (!(frame && model)) {
      return;
    }
    // Keep the authored item pivot on the frame even when the model is turned.
    model.position.set(...entry.pivot).negate();
    const attachment = new Group();
    attachment.name = `worn-${slot}`;
    attachment.position.set(...entry.at);
    attachment.rotation.set(...(entry.turn.map((degrees) => (degrees * Math.PI) / 180) as Vec3));
    attachment.add(model);
    attachment.traverse((object) => {
      object.layers.mask = frame.layers.mask;
    });
    frame.add(castsAndReceives(attachment));
    const { part } = this.figure.attachmentFrames[entry.frame]!;
    const covered = (entry.covers ?? []).flatMap((name) => this.baseParts.get(`${part}/${name}`) ?? []);
    return { group: attachment, covered };
  }
}
