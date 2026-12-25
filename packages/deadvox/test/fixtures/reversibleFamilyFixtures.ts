import { authoringIssues, type Registry } from '@skelly/engine/content';
import { buildFixtureRegistry as buildRegistry, FIXTURE_MATERIAL, fixtureBreach } from '../economyFixtures.ts';

export const baseSupport = {
  source: 'reversible-support.json',
  data: {
    recipeCategories: [{ id: 'materials', label: 'Materials', order: 0 }],
    skills: [
      {
        id: 'crafting',
        capability: 'crafting',
        name: 'Crafting',
        training: { craftingTierOffset: 0, activities: {} },
      },
    ],
    items: [
      { id: 'part_a', name: 'Part A', category: 'material', weight: 50, size: [1, 1] },
      { id: 'part_b', name: 'Part B', category: 'material', weight: 50, size: [1, 1] },
      { id: 'fastener', name: 'Fastener', category: 'material', weight: 10, size: [1, 1] },
      {
        id: 'cell',
        name: 'Cell',
        category: 'material',
        weight: 30,
        size: [1, 1],
        consumable: { capacity: 10, rechargeable: { microjoulesPerCharge: 100 } },
      },
    ],
  },
};
export const checkReversibleFamily = (data: Record<string, unknown>) => {
  const built = buildRegistry([baseSupport, { source: 'reversible-fixture.json', data }]);
  return { buildIssues: built.issues, authoring: authoringIssues(built.registry) };
};

export const defaultAttachmentFixture = (baseRegistry: Registry) => {
  const firearmWithDefaults = [...baseRegistry.items.values()].find((item) => {
    const attachments = item.model ? baseRegistry.models.get(item.model)?.gun?.attachments : undefined;
    return (attachments?.length ?? 0) >= 2;
  });
  if (!firearmWithDefaults) {
    throw new Error('Expected a base firearm with at least two default attachments');
  }
  const gunAttachments = baseRegistry.models.get(firearmWithDefaults.model!)!.gun!.attachments!;
  const attachmentItem = gunAttachments
    .map((attachment) =>
      [...baseRegistry.items.values()].find(
        (item) =>
          item.model &&
          baseRegistry.models.get(item.model)?.gun?.attachment?.id === attachment.id &&
          !item.consumable &&
          !item.consumableSlot &&
          !item.igniter &&
          !item.food &&
          !item.vessel &&
          !item.light,
      ),
    )
    .find((item): item is NonNullable<typeof item> => item !== undefined);
  if (!attachmentItem) {
    throw new Error('Expected a standalone default attachment item');
  }
  const validCategory = [...baseRegistry.recipeCategories.keys()][0]!;
  const civilianRifle = {
    id: 'fixture_civilian_rifle',
    name: 'Fixture civilian rifle',
    category: 'weapon' as const,
    size: firearmWithDefaults.size,
    firearm: firearmWithDefaults.firearm,
    model: firearmWithDefaults.model,
  };
  return { firearmWithDefaults, attachmentItem, validCategory, civilianRifle };
};

export const buildSharedGunFixtureData = (
  baseRegistry: Registry,
  prefix: string,
  modelCount: number,
  attachmentCount: number,
) => {
  const firearmDonor = [...baseRegistry.items.values()].find((item) => {
    const model = item.model ? baseRegistry.models.get(item.model) : undefined;
    return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
  })!;
  const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
  const templateAttachment = baseGunModel.gun!.attachments![0]!;
  const templateAttachItem = [...baseRegistry.items.values()].find(
    (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
  )!;
  const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
  const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
  const slots = Array.from({ length: attachmentCount }, (_slot, i) => ({
    id: `${prefix}_slot_${i}`,
    mount: 'muzzle' as const,
    position: [0, 0, 0.3] as [number, number, number],
    direction: [0, 0, 1] as [number, number, number],
    up: [0, 1, 0] as [number, number, number],
  }));
  const attachMetas = Array.from({ length: attachmentCount }, (_att, i) => ({
    id: `${prefix}_att_${i}`,
    kind: 'muzzle-device' as const,
    mount: 'muzzle' as const,
    mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
    properties: {},
  }));
  const attachments = slots.map((slot, i) => ({
    ...attachMetas[i]!,
    node: templateAttachment.node,
    mountedAt: slot.id,
  }));
  return {
    firearmDonor,
    baseGunModel,
    baseGunAtomModel,
    baseAttachAtomModel,
    sounds: [...baseRegistry.sounds.values()],
    slots,
    attachMetas,
    attachments,
    models: [
      ...Array.from({ length: modelCount }, (_m, m) => ({
        ...baseGunAtomModel,
        id: `${prefix}_model_${m}`,
        collision: baseAttachAtomModel.collision,
        gun: {
          ...baseGunModel.gun!,
          attachmentSlots: slots,
          attachments,
          compatibility: undefined,
          compatibilityPairs: undefined,
        },
      })),
      ...attachMetas.map((meta, i) => ({
        ...baseAttachAtomModel,
        id: `${prefix}_att_model_${i}`,
        gun: { attachment: meta },
      })),
    ],
    attachItems: attachMetas.map((_meta, i) => ({
      id: `${prefix}_att_item_${i}`,
      name: `A${i}`,
      category: 'misc' as const,
      weight: 10,
      size: [1, 1] as [number, number],
      workInProgress: false,
      model: `${prefix}_att_model_${i}`,
    })),
    gunItems: Array.from({ length: modelCount }, (_m, m) => ({
      id: `${prefix}_gun_${m}`,
      name: `G${m}`,
      category: 'weapon' as const,
      weight: 1000,
      size: firearmDonor.size,
      firearm: firearmDonor.firearm,
      workInProgress: false,
      model: `${prefix}_model_${m}`,
    })),
  };
};

export const buildBitmaskGunFixtureData = (
  baseRegistry: Registry,
  prefix: string,
  spec: {
    readonly modelCount: number;
    readonly attachmentCount: number;
    readonly bitmaskStart: number;
    readonly bitmaskBits: number;
  },
) => {
  const shared = buildSharedGunFixtureData(baseRegistry, prefix, 1, spec.attachmentCount);
  const models = [
    ...Array.from({ length: spec.modelCount }, (_m, m) => {
      const bit = m >= spec.bitmaskStart && m < spec.bitmaskStart + spec.bitmaskBits ? m - spec.bitmaskStart : -1;
      const pickedIndices =
        bit < 0
          ? Array.from({ length: spec.attachmentCount }, (_i, i) => i)
          : Array.from({ length: spec.attachmentCount }, (_i, i) => i).filter((j) => (j & (1 << bit)) !== 0);
      return {
        ...shared.baseGunAtomModel,
        id: `${prefix}_model_${m}`,
        collision: shared.baseAttachAtomModel.collision,
        gun: {
          ...shared.baseGunModel.gun!,
          attachmentSlots: pickedIndices.map((j) => shared.slots[j]!),
          attachments: pickedIndices.map((j) => shared.attachments[j]!),
          compatibility: undefined,
          compatibilityPairs: undefined,
        },
      };
    }),
    ...shared.attachMetas.map((meta, i) => ({
      ...shared.baseAttachAtomModel,
      id: `${prefix}_att_model_${i}`,
      gun: { attachment: meta },
    })),
  ];
  const gunItems = Array.from({ length: spec.modelCount }, (_m, m) => ({
    id: `${prefix}_gun_${m}`,
    name: `G${m}`,
    category: 'weapon' as const,
    weight: 1000,
    size: shared.firearmDonor.size,
    firearm: shared.firearmDonor.firearm,
    workInProgress: false,
    model: `${prefix}_model_${m}`,
  }));
  return { ...shared, models, gunItems };
};

export const pickCombinations = (pool: readonly number[], choose: number, limit: number): number[][] => {
  const out: number[][] = [];
  const cur: number[] = [];
  const walk = (start: number): void => {
    if (out.length >= limit) {
      return;
    }
    if (cur.length === choose) {
      out.push([...cur]);
      return;
    }
    for (let i = start; i < pool.length && out.length < limit; i += 1) {
      cur.push(pool[i]!);
      walk(i + 1);
      cur.pop();
    }
  };
  walk(0);
  return out;
};

export const COMPACT_PAIR_SIG_PATTERN = /^\d+,\d+$/;
export const COMPACT_MULTI_SIG_PATTERN = /^\d+(?:,\d+)+$/;

export function isFixtureModelCompRef(value: unknown, modelIdPrefix: string): boolean {
  if (typeof value !== 'object' || value === null || !('kind' in value) || value.kind !== 'model') {
    return false;
  }
  const { model } = value as { readonly model?: unknown };
  return (
    typeof model === 'object' &&
    model !== null &&
    'id' in model &&
    typeof (model as { readonly id?: unknown }).id === 'string' &&
    (model as { readonly id: string }).id.startsWith(modelIdPrefix)
  );
}

export function measureLongModelIdBlueprintSignatures(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly guns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly blueprintCount: number;
  readonly longModelIdLen: number;
}) {
  const { baseSupportSource, guns, blueprintCount, longModelIdLen } = spec;
  const prefix = `fixture_r25_f1_n${blueprintCount}`;
  const longModelMarker = `${prefix}_long_m_`;
  const longModelId = `${longModelMarker}${'x'.repeat(longModelIdLen)}`;
  const uniqueGuns = buildOneAttGunArrays(prefix, blueprintCount, guns, { shortTag: 'U' });
  const templateNode = guns.baseGunModel.gun!.attachments![0]!.node;
  const commonSlot = {
    id: `${prefix}_cslot`,
    mount: 'muzzle' as const,
    position: [0, 0, 0.3] as [number, number, number],
    direction: [0, 0, 1] as [number, number, number],
    up: [0, 1, 0] as [number, number, number],
  };
  const commonMeta = {
    id: `${prefix}_catt`,
    kind: 'muzzle-device' as const,
    mount: 'muzzle' as const,
    mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
    properties: {},
  };
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: guns.sounds,
      models: [
        ...guns.models,
        ...uniqueGuns.models,
        {
          ...guns.baseAttachAtomModel,
          id: `${prefix}_catt_model`,
          gun: { attachment: commonMeta },
        },
        {
          ...guns.baseGunAtomModel,
          id: longModelId,
          collision: guns.baseAttachAtomModel.collision,
          gun: {
            ...guns.baseGunModel.gun!,
            attachmentSlots: [commonSlot],
            attachments: [{ ...commonMeta, node: templateNode, mountedAt: commonSlot.id }],
            compatibility: undefined,
            compatibilityPairs: undefined,
          },
        },
      ],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R25 F1 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...guns.attachItems,
        ...guns.gunItems,
        ...uniqueGuns.items,
        {
          id: `${prefix}_catt_item`,
          name: 'CA0',
          category: 'misc' as const,
          weight: 10,
          size: [1, 1] as [number, number],
          workInProgress: false,
          model: `${prefix}_catt_model`,
        },
        {
          id: `${prefix}_cgun`,
          name: 'CG0',
          category: 'weapon' as const,
          weight: 1000,
          size: guns.firearmDonor.size,
          firearm: guns.firearmDonor.firearm,
          workInProgress: false,
          model: longModelId,
        },
      ],
      partBlueprints: Array.from({ length: blueprintCount }, (_b, i) => ({
        id: `${prefix}_bp_${i}`,
        slots: [
          {
            id: 'slot_common',
            name: 'Common',
            accepts: [`${prefix}_cgun`],
            initial: { item: `${prefix}_cgun`, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          },
          {
            id: 'slot_unique',
            name: 'Unique',
            accepts: [`${prefix}_gun_${i}`],
            initial: { item: `${prefix}_gun_${i}`, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          },
        ],
      })),
      furniture: Array.from({ length: blueprintCount }, (_f, i) => ({
        id: `${prefix}_furn_${i}`,
        name: `R25 F1 Furn ${i}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_bp_${i}` },
        ruin: { debris: [{ item: `${prefix}_cgun`, count: 1 }] },
      })),
    },
  };
  const placers = {
    source: `${prefix}-placers.json`,
    data: {
      recipes: Array.from({ length: blueprintCount }, (_r, i) => ({
        id: `${prefix}_place_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: `${prefix}_furn_${i}`, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  const heavyGunId = (guns.gunItems[0] as { readonly id: string }).id;
  const pushOver = {
    source: `${prefix}-push.json`,
    data: {
      recipes: Array.from({ length: 2200 }, (_r, i) => ({
        id: `${prefix}_push_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: heavyGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };

  const originalSet = Map.prototype.set;
  let longModelKeyChars = 0;
  let longModelCompSigKeys = 0;
  let internedSigCount = 0;
  let internedSigChars = 0;
  Map.prototype.set = function (key, value) {
    if (typeof key === 'string') {
      if (key.includes(longModelMarker)) {
        longModelKeyChars += key.length;
        if (key.includes(',') || key.includes('\0')) {
          longModelCompSigKeys += 1;
        }
      }
      if (typeof value === 'number' && COMPACT_PAIR_SIG_PATTERN.test(key)) {
        internedSigCount += 1;
        internedSigChars += key.length;
      }
    }
    return originalSet.call(this, key, value);
  };
  try {
    return {
      built: buildRegistry([baseSupportSource, support, placers, pushOver]),
      blueprintCount,
      longModelKeyChars,
      longModelCompSigKeys,
      internedSigCount,
      internedSigChars,
    };
  } finally {
    Map.prototype.set = originalSet;
  }
}

export function measureCyclicHighOverlapBlueprints(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly heavyGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly blueprintCount: number;
  readonly poolSize: number;
  readonly cycles: number;
}) {
  const { baseSupportSource, heavyGuns, blueprintCount, poolSize, cycles } = spec;
  const prefix = `fixture_r25_f2_c${cycles}`;
  const poolGuns = buildOneAttGunArrays(prefix, poolSize, heavyGuns, { shortTag: 'P' });
  const heavyGunId = (heavyGuns.gunItems[0] as { readonly id: string }).id;
  // Each blueprint pairs the 1,000-att heavy gun (weight > half the blueprint) with poolSize - 1 pool guns,
  // omitting one distinct gun per blueprint so all blueprintCount blueprints are distinct.
  const partBlueprints = Array.from({ length: blueprintCount }, (_b, b) => {
    const slots = [
      {
        id: 'slot_heavy',
        name: 'Heavy',
        accepts: [heavyGunId],
        initial: { item: heavyGunId, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      },
    ];
    for (let p = 0; p < poolSize; p += 1) {
      if (p === b) {
        continue;
      }
      slots.push({
        id: `slot_${p}`,
        name: `Slot ${p}`,
        accepts: [`${prefix}_gun_${p}`],
        initial: { item: `${prefix}_gun_${p}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      });
    }
    return { id: `${prefix}_bp_${b}`, slots };
  });
  const entityCount = blueprintCount * cycles;
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: heavyGuns.sounds,
      models: [...heavyGuns.models, ...poolGuns.models],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R25 F2 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...heavyGuns.attachItems,
        ...heavyGuns.gunItems,
        ...poolGuns.items,
      ],
      partBlueprints,
      furniture: Array.from({ length: entityCount }, (_f, idx) => ({
        id: `${prefix}_furn_${idx}`,
        name: `R25 F2 Furn ${idx}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_bp_${idx % blueprintCount}` },
        ruin: { debris: [{ item: heavyGunId, count: 1 }] },
      })),
    },
  };
  const placers = {
    source: `${prefix}-placers.json`,
    data: {
      recipes: Array.from({ length: entityCount }, (_r, idx) => ({
        id: `${prefix}_place_${idx}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: `${prefix}_furn_${idx}`, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };

  const originalMapSet = Map.prototype.set;
  const originalSetHas = Set.prototype.has;
  const distinctDeltaCacheKeys = new Set<string>();
  let modelCompInternSets = 0;
  let bpCompMapSets = 0;
  let heavyOverlapSetHas = 0;
  Map.prototype.set = function (key, value) {
    if (typeof key === 'string' && typeof value === 'object' && value !== null && 'extraCompSigKey' in value) {
      distinctDeltaCacheKeys.add(key);
    }
    if (isFixtureModelCompRef(value, `${prefix}_model_`)) {
      if (typeof key === 'string') {
        bpCompMapSets += 1;
      } else {
        modelCompInternSets += 1;
      }
    }
    return originalMapSet.call(this, key, value);
  };
  Set.prototype.has = function (value) {
    if (isFixtureModelCompRef(value, 'fixture_r25_f2_heavy_model_')) {
      heavyOverlapSetHas += 1;
    }
    return originalSetHas.call(this, value);
  };
  try {
    return {
      built: buildRegistry([baseSupportSource, support, placers]),
      distinctDeltaCacheKeys: distinctDeltaCacheKeys.size,
      modelCompInternSets,
      bpCompMapSets,
      heavyOverlapSetHas,
    };
  } finally {
    Map.prototype.set = originalMapSet;
    Set.prototype.has = originalSetHas;
  }
}

function buildWindowSpec(shardItemId: string, soundId: string) {
  return {
    inside: 'front' as const,
    hinge: 'low' as const,
    thicknessBlocks: 0.2,
    frameWidthBlocks: 0.1,
    sashWidthBlocks: 0.1,
    passageLeewayMetres: 0.1,
    openTurnRadians: 1.5,
    handlingSimSeconds: 1,
    initialPane: 'intact' as const,
    initialLatched: false,
    minimumForce: 1,
    breakForce: 5,
    forceTaken: 2,
    shards: { item: shardItemId, count: 1 },
    impactSound: soundId,
    shatterSound: soundId,
    glass: { color: '#aaccff', opacity: 0.4, thicknessBlocks: 0.05 },
    hardwareColor: '#555555',
    hardwareSizeBlocks: 0.05,
    remnantHeightBlocks: 0.1,
  };
}

function buildOneAttGunArrays(
  prefix: string,
  count: number,
  donor: {
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  },
  opts?: { readonly sharp?: boolean | undefined; readonly shortTag?: string | undefined },
) {
  const sharp = opts?.sharp ?? false;
  const tag = opts?.shortTag ?? 'B';
  const templateNode = donor.baseGunModel.gun!.attachments![0]!.node;
  const slots = Array.from({ length: count }, (_s, i) => ({
    id: `${prefix}_slot_${i}`,
    mount: 'muzzle' as const,
    position: [0, 0, 0.3] as [number, number, number],
    direction: [0, 0, 1] as [number, number, number],
    up: [0, 1, 0] as [number, number, number],
  }));
  const metas = Array.from({ length: count }, (_a, i) => ({
    id: `${prefix}_att_${i}`,
    kind: 'muzzle-device' as const,
    mount: 'muzzle' as const,
    mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
    properties: {},
  }));
  const models = [
    ...metas.map((meta, i) => ({
      ...donor.baseAttachAtomModel,
      id: `${prefix}_att_model_${i}`,
      gun: { attachment: meta },
    })),
    ...slots.map((slot, i) => ({
      ...donor.baseGunAtomModel,
      id: `${prefix}_model_${i}`,
      collision: donor.baseAttachAtomModel.collision,
      gun: {
        ...donor.baseGunModel.gun!,
        attachmentSlots: [slot],
        attachments: [{ ...metas[i]!, node: templateNode, mountedAt: slot.id }],
        compatibility: undefined,
        compatibilityPairs: undefined,
      },
    })),
  ];
  const items = [
    ...metas.map((_m, i) => ({
      id: `${prefix}_att_item_${i}`,
      name: `${tag}A${i}`,
      category: 'misc' as const,
      weight: 10,
      size: [1, 1] as [number, number],
      workInProgress: false,
      model: `${prefix}_att_model_${i}`,
    })),
    ...slots.map((_s, i) => ({
      id: `${prefix}_gun_${i}`,
      name: `${tag}G${i}`,
      category: 'weapon' as const,
      weight: 1000,
      size: donor.firearmDonor.size,
      firearm: donor.firearmDonor.firearm,
      workInProgress: false,
      ...(sharp ? { groundHazard: 'sharp' as const } : {}),
      model: `${prefix}_model_${i}`,
    })),
  ];
  return { models, items };
}

export function measureSharedBlueprintDeltaCacheKeys(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly guns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly size: number;
  readonly distinctDebris: boolean;
}) {
  const { baseSupportSource, guns, size, distinctDebris } = spec;
  const prefix = `fixture_r24_f1_${distinctDebris ? 'd' : 's'}_${size}`;
  const bpGuns = buildOneAttGunArrays(prefix, size, guns);
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: guns.sounds,
      models: [...guns.models, ...bpGuns.models],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R24 F1 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...guns.attachItems,
        ...guns.gunItems,
        ...bpGuns.items,
      ],
      partBlueprints: [
        {
          id: `${prefix}_bp`,
          slots: Array.from({ length: size }, (_s, i) => ({
            id: `slot_${i}`,
            name: `Slot ${i}`,
            accepts: [`${prefix}_gun_${i}`],
            initial: { item: `${prefix}_gun_${i}`, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          })),
        },
      ],
      furniture: Array.from({ length: size }, (_f, i) => ({
        id: `${prefix}_furn_${i}`,
        name: `R24 F1 Furn ${i}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_bp` },
        ruin: { debris: [{ item: `${prefix}_gun_${distinctDebris ? i : 0}`, count: 1 }] },
      })),
    },
  };
  const placers = {
    source: `${prefix}-placers.json`,
    data: {
      recipes: Array.from({ length: size }, (_r, i) => ({
        id: `${prefix}_place_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: `${prefix}_furn_${i}`, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  const heavyGunId = (guns.gunItems[0] as { readonly id: string }).id;
  const pushOver = {
    source: `${prefix}-push.json`,
    data: {
      recipes: Array.from({ length: 2200 }, (_r, i) => ({
        id: `${prefix}_push_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: heavyGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };

  const originalSet = Map.prototype.set;
  const distinctDeltaCacheKeys = new Set<string>();
  let deltaCacheKeyChars = 0;
  let longSigMapKeyChars = 0;
  Map.prototype.set = function (key, value) {
    if (typeof key === 'string') {
      if (typeof value === 'object' && value !== null && 'extraCompSigKey' in value) {
        distinctDeltaCacheKeys.add(key);
        deltaCacheKeyChars += key.length;
      }
      if (key.length > 500 && COMPACT_MULTI_SIG_PATTERN.test(key)) {
        longSigMapKeyChars += key.length;
      }
    }
    return originalSet.call(this, key, value);
  };
  try {
    return {
      built: buildRegistry([baseSupportSource, support, placers, pushOver]),
      distinctDeltaCacheKeys: distinctDeltaCacheKeys.size,
      deltaCacheKeyChars,
      longSigMapKeyChars,
    };
  } finally {
    Map.prototype.set = originalSet;
  }
}

export function measureDenseAlternatingPrimaryBitsets(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly guns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
  };
  readonly combos: readonly (readonly number[])[];
}) {
  const { baseSupportSource, guns, combos } = spec;
  const prefix = 'fixture_r24_f3_dense';
  // Two dense blueprints sharing all but their final model, including the bitmask models so each covers many classes.
  const makeDenseBp = (id: string, lastModel: number) => ({
    id,
    slots: [
      ...Array.from({ length: 34 }, (_s, i) => ({
        id: `slot_${i}`,
        name: `Slot ${i}`,
        accepts: [`${prefix}_gun_${i}`],
        initial: { item: `${prefix}_gun_${i}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      })),
      ...Array.from({ length: 10 }, (_s, i) => ({
        id: `slot_b_${i}`,
        name: `Slot B${i}`,
        accepts: [`${prefix}_gun_${36 + i}`],
        initial: { item: `${prefix}_gun_${36 + i}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      })),
      {
        id: 'slot_last',
        name: 'Slot Last',
        accepts: [`${prefix}_gun_${lastModel}`],
        initial: { item: `${prefix}_gun_${lastModel}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      },
    ],
  });
  const furniture = combos.map((combo, idx) => ({
    id: `${prefix}_furn_${idx}`,
    name: `Dense Furn ${idx}`,
    size: [1, 1, 1] as [number, number, number],
    color: '#808080',
    massKg: 5,
    breach: fixtureBreach(),
    material: FIXTURE_MATERIAL,
    takeApart: { parts: `${prefix}_bp_${idx % 2}` },
    ruin: {
      debris: combo.map((m) => ({ item: `${prefix}_gun_${m}`, count: 1 })),
    },
  }));
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: guns.sounds,
      models: guns.models,
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R24 F3 Dense Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...guns.attachItems,
        ...guns.gunItems,
      ],
      partBlueprints: [makeDenseBp(`${prefix}_bp_0`, 34), makeDenseBp(`${prefix}_bp_1`, 35)],
      furniture,
    },
  };
  const makePlacerSource = (label: string, parity: number, extraCount: number) => ({
    source: `${prefix}-placers-${label}.json`,
    data: {
      recipes: [
        ...furniture
          .filter((_f, idx) => idx % 2 === parity)
          .map((f) => ({
            id: `${f.id}_place`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { entity: f.id, count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: `${prefix}_raw`, count: 1 }]],
          })),
        ...Array.from({ length: extraCount }, (_r, i) => ({
          id: `${prefix}_${label}_pad_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: `${prefix}_gun_0`, count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
      ],
    },
  });
  const sourceA = makePlacerSource('a', 0, 0);
  const sourceB = makePlacerSource('b', 1, 1);

  const OriginalUint32Array = globalThis.Uint32Array;
  let uint32AllocCount = 0;
  globalThis.Uint32Array = new Proxy(OriginalUint32Array, {
    construct(target, args, newTarget) {
      uint32AllocCount += 1;
      return Reflect.construct(target, args, newTarget) as Uint32Array;
    },
  });
  try {
    return {
      built: buildRegistry([baseSupportSource, support, sourceA, sourceB]),
      uint32AllocCount,
    };
  } finally {
    globalThis.Uint32Array = OriginalUint32Array;
  }
}

export function measureSparsePrimaryBitsetAllocation(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly guns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly size: number;
  readonly copiesPerBlueprint: number;
}) {
  const { baseSupportSource, guns, size, copiesPerBlueprint } = spec;
  const prefix = `fixture_r24_f3_${copiesPerBlueprint}_${size}`;
  const bpGuns = buildOneAttGunArrays(prefix, size, guns);
  const furnCount = size * copiesPerBlueprint;
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: guns.sounds,
      models: [...guns.models, ...bpGuns.models],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R24 F3 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...guns.attachItems,
        ...guns.gunItems,
        ...bpGuns.items,
      ],
      partBlueprints: Array.from({ length: size }, (_b, i) => ({
        id: `${prefix}_bp_${i}`,
        slots: [
          {
            id: 'slot_a',
            name: 'Slot A',
            accepts: [`${prefix}_gun_${i}`],
            initial: { item: `${prefix}_gun_${i}`, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          },
          {
            id: 'slot_b',
            name: 'Slot B',
            accepts: [`${prefix}_gun_${(i + 1) % size}`],
            initial: { item: `${prefix}_gun_${(i + 1) % size}`, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          },
        ],
      })),
      furniture: Array.from({ length: furnCount }, (_f, idx) => {
        const bpIdx = idx % size;
        return {
          id: `${prefix}_furn_${idx}`,
          name: `R24 F3 Furn ${idx}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: `${prefix}_bp_${bpIdx}` },
          ruin: { debris: [{ item: `${prefix}_gun_${(bpIdx + 2) % size}`, count: 1 }] },
        };
      }),
    },
  };
  const placers = {
    source: `${prefix}-placers.json`,
    data: {
      recipes: Array.from({ length: furnCount }, (_r, idx) => ({
        id: `${prefix}_place_${idx}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: `${prefix}_furn_${idx}`, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  const heavyGunId = (guns.gunItems[0] as { readonly id: string }).id;
  const pushOver = {
    source: `${prefix}-push.json`,
    data: {
      recipes: Array.from({ length: 2200 }, (_r, i) => ({
        id: `${prefix}_push_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: heavyGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };

  const OriginalUint32Array = globalThis.Uint32Array;
  const OriginalInt32Array = globalThis.Int32Array;
  let uint32AllocCount = 0;
  let uint32AllocWords = 0;
  let maxPartitionStampLen = 0;
  globalThis.Uint32Array = new Proxy(OriginalUint32Array, {
    construct(target, args, newTarget) {
      const instance = Reflect.construct(target, args, newTarget) as Uint32Array;
      uint32AllocCount += 1;
      uint32AllocWords += instance.length;
      return instance;
    },
  });
  globalThis.Int32Array = new Proxy(OriginalInt32Array, {
    construct(target, args, newTarget) {
      const instance = Reflect.construct(target, args, newTarget) as Int32Array;
      if (instance.length > maxPartitionStampLen) {
        maxPartitionStampLen = instance.length;
      }
      return instance;
    },
  });
  try {
    return {
      built: buildRegistry([baseSupportSource, support, placers, pushOver]),
      size,
      uint32AllocCount,
      uint32AllocWords,
      maxPartitionStampLen,
    };
  } finally {
    globalThis.Uint32Array = OriginalUint32Array;
    globalThis.Int32Array = OriginalInt32Array;
  }
}

export function measureHeavyDebrisSharedBlueprint(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly debrisGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?:
        | {
            readonly attachments?: readonly { readonly node: unknown }[] | undefined;
          }
        | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly size: number;
  readonly overlapWithBlueprint: boolean;
  readonly windowShardMode?: 'none' | 'subset' | 'novel' | undefined;
}) {
  const { baseSupportSource, debrisGuns, size, overlapWithBlueprint, windowShardMode = 'none' } = spec;
  const soundId = (debrisGuns.sounds[0] as { readonly id: string }).id;
  const bpGuns = buildOneAttGunArrays('fixture_r23_f2_bp', size, debrisGuns, {
    sharp: windowShardMode === 'subset',
    shortTag: 'B',
  });
  const novelShards =
    windowShardMode === 'novel'
      ? buildOneAttGunArrays('fixture_r23_f2_shard', size, debrisGuns, { sharp: true, shortTag: 'S' })
      : undefined;
  const debrisRows = [
    ...Array.from({ length: 4 }, (_d, d) => ({ item: `fixture_r23_f2_deb_gun_${d}`, count: 1 })),
    ...(overlapWithBlueprint ? [{ item: 'fixture_r23_f2_bp_gun_0', count: 1 }] : []),
  ];
  const support = {
    source: 'fixture-r23-f2-support.json',
    data: {
      sounds: debrisGuns.sounds,
      models: [...debrisGuns.models, ...bpGuns.models, ...(novelShards?.models ?? [])],
      items: [
        {
          id: 'fixture_r23_f2_raw',
          name: 'R23 F2 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...debrisGuns.attachItems,
        ...debrisGuns.gunItems,
        ...bpGuns.items,
        ...(novelShards?.items ?? []),
      ],
      partBlueprints: [
        {
          id: 'fixture_r23_f2_bp',
          slots: Array.from({ length: size }, (_s, i) => ({
            id: `slot_${i}`,
            name: `Slot ${i}`,
            accepts: [`fixture_r23_f2_bp_gun_${i}`],
            initial: { item: `fixture_r23_f2_bp_gun_${i}`, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          })),
        },
      ],
      furniture: Array.from({ length: size }, (_f, i) => ({
        id: `fixture_r23_f2_furn_${i}`,
        name: `R23 F2 Furn ${i}`,
        size: (windowShardMode === 'none' ? [1, 1, 1] : [2, 2, 1]) as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: 'fixture_r23_f2_bp' },
        ruin: { debris: debrisRows },
        ...(windowShardMode === 'none'
          ? {}
          : {
              window: buildWindowSpec(
                windowShardMode === 'subset' ? `fixture_r23_f2_bp_gun_${i}` : `fixture_r23_f2_shard_gun_${i}`,
                soundId,
              ),
            }),
      })),
    },
  };
  const placers = {
    source: 'fixture-r23-f2-placers.json',
    data: {
      recipes: Array.from({ length: size }, (_r, i) => ({
        id: `fixture_r23_f2_place_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: `fixture_r23_f2_furn_${i}`, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: 'fixture_r23_f2_raw', count: 1 }]],
      })),
    },
  };
  // Ensure size=256 also exceeds the raw budget so diagnostic triple-delta collection always runs.
  const pushOver = {
    source: 'fixture-r23-f2-push.json',
    data: {
      recipes: Array.from({ length: 3000 }, (_r, i) => ({
        id: `fixture_r23_f2_push_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: 'fixture_r23_f2_deb_gun_0', count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: 'fixture_r23_f2_raw', count: 1 }]],
      })),
    },
  };

  const originalSet = Map.prototype.set;
  let modelCompInternSets = 0;
  let bpCompMapSets = 0;
  let deltaCacheSets = 0;
  Map.prototype.set = function (key, value) {
    if (typeof value === 'object' && value !== null) {
      if (isFixtureModelCompRef(value, 'fixture_r23_f2_bp_model_')) {
        if (typeof key === 'string') {
          bpCompMapSets += 1;
        } else {
          modelCompInternSets += 1;
        }
      }
      if (typeof key === 'string' && 'extraCompSigKey' in value) {
        deltaCacheSets += 1;
      }
    }
    return originalSet.call(this, key, value);
  };
  try {
    return {
      built: buildRegistry([baseSupportSource, support, placers, pushOver]),
      size,
      modelCompInternSets,
      bpCompMapSets,
      deltaCacheSets,
    };
  } finally {
    Map.prototype.set = originalSet;
  }
}

function buildModelPartitionSkipper(
  prefix: string,
  donor: {
    readonly models: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  },
  sourceCount: number,
  pairsPerSource: number,
) {
  const modelCount = sourceCount * pairsPerSource * 2;
  const templateNode = donor.baseGunModel.gun!.attachments![0]!.node;
  const heavyModel = donor.models[0] as {
    readonly gun: {
      readonly attachmentSlots: readonly unknown[];
      readonly attachments: readonly unknown[];
    };
  };
  const hubAttMeta = {
    id: `${prefix}_hub_att`,
    kind: 'muzzle-device' as const,
    mount: 'muzzle' as const,
    mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
    properties: {},
  };
  const hubSlot = {
    id: `${prefix}_hub_slot`,
    mount: 'muzzle' as const,
    position: [0, 0, 0.3] as [number, number, number],
    direction: [0, 0, 1] as [number, number, number],
    up: [0, 1, 0] as [number, number, number],
  };
  // One attachment model carrying 1,000 nested attachments lets 1,050 tiny 1-slot models exceed MAX_RAW_MATERIAL_WORK
  // in totalCompSize (1,050 × 1,001 > 1,048,576), forcing direct triple refinement without a component partition.
  const models: unknown[] = [
    {
      ...donor.baseAttachAtomModel,
      id: `${prefix}_hub_att_model`,
      gun: {
        attachment: hubAttMeta,
        attachmentSlots: heavyModel.gun.attachmentSlots,
        attachments: heavyModel.gun.attachments,
      },
    },
    ...Array.from({ length: modelCount }, (_m, h) => ({
      ...donor.baseGunAtomModel,
      id: `${prefix}_skip_model_${h}`,
      collision: donor.baseAttachAtomModel.collision,
      gun: {
        ...donor.baseGunModel.gun!,
        attachmentSlots: [hubSlot],
        attachments: [{ ...hubAttMeta, node: templateNode, mountedAt: hubSlot.id }],
        compatibility: undefined,
        compatibilityPairs: undefined,
      },
    })),
  ];
  const items: unknown[] = [
    {
      id: `${prefix}_hub_att_item`,
      name: 'HBA',
      category: 'misc' as const,
      weight: 10,
      size: [1, 1] as [number, number],
      workInProgress: false,
      model: `${prefix}_hub_att_model`,
    },
    ...Array.from({ length: modelCount }, (_m, h) => ({
      id: `${prefix}_skip_gun_${h}`,
      name: `HG${h}`,
      category: 'weapon' as const,
      weight: 500,
      size: donor.firearmDonor.size,
      firearm: donor.firearmDonor.firearm,
      workInProgress: false,
      model: `${prefix}_skip_model_${h}`,
    })),
  ];
  const sources = Array.from({ length: sourceCount }, (_s, s) => ({
    source: `${prefix}-skip-${s}.json`,
    data: {
      items: Array.from({ length: pairsPerSource }, (_p, p) => {
        const startModel = (s * pairsPerSource + p) * 2;
        return {
          id: `${prefix}_skip_${s}_${p}`,
          name: `SK${s}_${p}`,
          category: 'misc' as const,
          weight: 2,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [
            { item: `${prefix}_skip_gun_${startModel}`, count: 1 },
            { item: `${prefix}_skip_gun_${startModel + 1}`, count: 1 },
          ],
        };
      }),
    },
  }));
  return { models, items, sources };
}

function retagItemNames(items: readonly unknown[], tag: string): unknown[] {
  return items.map((item, i) => ({ ...(item as Record<string, unknown>), name: `${tag}${i}` }));
}

export function prepareDirectUnionCacheAfterOverlapExhaustion(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly heavyGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly pGuns: {
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
  };
  readonly qGuns: {
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
  };
}) {
  const { baseSupportSource, heavyGuns, pGuns, qGuns } = spec;
  const prefix = 'fixture_r26_f1';
  const soundId = (heavyGuns.sounds[0] as { readonly id: string }).id;
  const heavyGunId = (heavyGuns.gunItems[0] as { readonly id: string }).id;
  const pGun = { ...(pGuns.gunItems[0] as { readonly id: string }), name: 'PG0', groundHazard: 'sharp' as const };
  const pGunId = pGun.id;
  const qGunId = (qGuns.gunItems[0] as { readonly id: string }).id;
  const pAttIds = (pGuns.attachItems as readonly { readonly id: string }[]).map((item) => item.id);

  // Small helper guns: X (paired with P in aaa_t1's primary) and D0, D1 (shared delta D).
  const smallGuns = buildOneAttGunArrays(`${prefix}_sm`, 3, heavyGuns, { shortTag: 'S' });
  const xGunId = `${prefix}_sm_gun_0`;
  const xAttId = `${prefix}_sm_att_item_0`;
  const d0GunId = `${prefix}_sm_gun_1`;
  const d1GunId = `${prefix}_sm_gun_2`;

  // 1 × 525 2-model salvage items total 1,050 distinct 1,001-fitted models > MAX_RAW_MATERIAL_WORK (skips partition).
  const skipper = buildModelPartitionSkipper(prefix, heavyGuns, 1, 525);

  // 33 distinct 1,024-slot blueprints × 32 1,024-row debris arrays spend 1,023 × 1,024 = 1,047,552 overlap checks;
  // 32 × 32 single-component tail pairs (nnn_*) then drain the remaining <= 1,024 checks all the way to 0 so even
  // single-component shard overlap checks exhaust during refinement.
  const exhaustPool = buildOneAttGunArrays(`${prefix}_ex`, 1090, heavyGuns, { shortTag: 'E' });
  const exhaustBps = Array.from({ length: 33 }, (_b, b) => ({
    id: `${prefix}_ebp_${b}`,
    slots: Array.from({ length: 1024 }, (_s, s) => {
      const gunIdx = s >= b ? s + 1 : s;
      return {
        id: `slot_${s}`,
        name: `Slot ${s}`,
        accepts: [`${prefix}_ex_gun_${gunIdx}`],
        initial: { item: `${prefix}_ex_gun_${gunIdx}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      };
    }),
  }));
  const tailBps = Array.from({ length: 32 }, (_b, b) => ({
    id: `${prefix}_tbp_${b}`,
    slots: [
      {
        id: 'slot_0',
        name: 'Slot 0',
        accepts: [`${prefix}_ex_gun_${b}`],
        initial: { item: `${prefix}_ex_gun_${b}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      },
    ],
  }));
  const debrisArrays = Array.from({ length: 32 }, (_d, d) =>
    Array.from({ length: 1024 }, (_s, s) => ({ item: `${prefix}_ex_gun_${34 + d + s}`, count: 1 })),
  );
  const exhaustFurniture: {
    readonly id: string;
    readonly name: string;
    readonly size: [number, number, number];
    readonly color: string;
    readonly massKg: number;
    readonly breach: ReturnType<typeof fixtureBreach>;
    readonly material: string;
    readonly takeApart: { readonly parts: string };
    readonly ruin: { readonly debris: { readonly item: string; readonly count: number }[] };
  }[] = [];
  for (let b = 0; b < 33; b += 1) {
    for (let d = 0; d < 32; d += 1) {
      const idx = b * 32 + d;
      exhaustFurniture.push({
        id: `mmm_${prefix}_ex_${String(idx).padStart(4, '0')}`,
        name: `EX${idx}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_ebp_${b}` },
        ruin: { debris: debrisArrays[d]! },
      });
    }
  }
  const tailFurniture: typeof exhaustFurniture = [];
  for (let b = 0; b < 32; b += 1) {
    for (let d = 0; d < 32; d += 1) {
      const idx = b * 32 + d;
      tailFurniture.push({
        id: `nnn_${prefix}_tail_${String(idx).padStart(4, '0')}`,
        name: `ET${idx}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_tbp_${b}` },
        ruin: { debris: [{ item: `${prefix}_ex_gun_${32 + d}`, count: 1 }] },
      });
    }
  }
  const exhaustSources = Array.from({ length: 2 }, (_s, s) => {
    const slice = [...exhaustFurniture.slice(s * 528, (s + 1) * 528), ...tailFurniture.slice(s * 512, (s + 1) * 512)];
    return {
      source: `${prefix}-ex-${s}.json`,
      data: {
        furniture: slice,
        recipes: slice.map((f) => ({
          id: `${f.id}_place`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: f.id, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
      },
    };
  });

  // aaa_t1 sorts before mmm_* (overlap budget intact -> resolves redundant P shard during summarization) and refines
  // first after budget exhaustion (recomputing layers [D, P]). zzz_t2_* share D with explicit P attachments in debris.
  const t2Count = 20;
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: heavyGuns.sounds,
      models: [
        ...heavyGuns.models,
        ...pGuns.models,
        ...qGuns.models,
        ...smallGuns.models,
        ...exhaustPool.models,
        ...skipper.models,
      ],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R26 F1 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...retagItemNames(heavyGuns.attachItems, 'ZA'),
        ...retagItemNames(heavyGuns.gunItems, 'ZG'),
        ...retagItemNames(pGuns.attachItems, 'PA'),
        pGun,
        ...retagItemNames(qGuns.attachItems, 'QA'),
        ...retagItemNames(qGuns.gunItems, 'QG'),
        ...smallGuns.items,
        ...exhaustPool.items,
        ...skipper.items,
      ],
      partBlueprints: [
        ...exhaustBps,
        ...tailBps,
        {
          id: `${prefix}_bp_t1`,
          slots: [
            {
              id: 'slot_p',
              name: 'P',
              accepts: [pGunId],
              initial: { item: pGunId, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            },
            {
              id: 'slot_x',
              name: 'X',
              accepts: [xGunId],
              initial: { item: xGunId, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            },
          ],
        },
        {
          id: `${prefix}_bp_q`,
          slots: [
            {
              id: 'slot_q',
              name: 'Q',
              accepts: [qGunId],
              initial: { item: qGunId, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            },
          ],
        },
      ],
      furniture: [
        // Two aaa_t1 copies give bp_t1 ([P, X], compSize 501) reuse savings 501 > shard P (500) > D (42), so bp_t1
        // wins primary while D and shard P are the two extra layers.
        ...Array.from({ length: 2 }, (_t, i) => ({
          id: `aaa_${prefix}_t1_${i}`,
          name: `T1_${i}`,
          size: [2, 2, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: `${prefix}_bp_t1` },
          window: buildWindowSpec(pGunId, soundId),
          ruin: {
            debris: [
              { item: d0GunId, count: 1 },
              { item: d1GunId, count: 1 },
              { item: xAttId, count: 1 },
            ],
          },
        })),
        ...Array.from({ length: t2Count }, (_t, i) => ({
          id: `zzz_${prefix}_t2_${String(i).padStart(2, '0')}`,
          name: `T2_${i}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: `${prefix}_bp_q` },
          ruin: {
            debris: [
              { item: d0GunId, count: 1 },
              { item: d1GunId, count: 1 },
              ...pAttIds.map((item) => ({ item, count: 1 })),
            ],
          },
        })),
      ],
    },
  };
  // sourceA lower (~2,998,008) < poisoned (~2,998,096) < sourceB (3,002,994) < exact (~3,008,096).
  const sourceA = {
    source: `${prefix}-a.json`,
    data: {
      recipes: [
        ...Array.from({ length: 2 }, (_t, i) => ({
          id: `${prefix}_place_t1_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `aaa_${prefix}_t1_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
        ...Array.from({ length: t2Count }, (_t, i) => ({
          id: `${prefix}_place_t2_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `zzz_${prefix}_t2_${String(i).padStart(2, '0')}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
        ...Array.from({ length: 2980 }, (_r, i) => ({
          id: `${prefix}_a_pad_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: heavyGunId, count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
      ],
    },
  };
  const sourceB = {
    source: `${prefix}-b.json`,
    data: {
      recipes: Array.from({ length: 2997 }, (_r, i) => ({
        id: `${prefix}_b_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: heavyGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };

  const sharedSources = [baseSupportSource, support, ...skipper.sources, ...exhaustSources];
  return {
    run(order: 'ab' | 'ba') {
      return buildRegistry(
        order === 'ab' ? [...sharedSources, sourceA, sourceB] : [...sharedSources, sourceB, sourceA],
      );
    },
  };
}

export function measurePrimaryExcludedPartitionAttribution(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly heavyGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
}) {
  const { baseSupportSource, heavyGuns } = spec;
  const prefix = 'fixture_r26_f2';
  const soundId = (heavyGuns.sounds[0] as { readonly id: string }).id;
  const pGun = { ...(heavyGuns.gunItems[0] as { readonly id: string }), groundHazard: 'sharp' as const };
  const pGunId = pGun.id;
  const templateNode = heavyGuns.baseGunModel.gun!.attachments![0]!.node;
  const pGunModel = heavyGuns.models[0] as {
    readonly gun: {
      readonly attachmentSlots: readonly { readonly id: string }[];
      readonly attachments: readonly {
        readonly id: string;
        readonly kind: string;
        readonly mount: string;
        readonly mountFrame: unknown;
        readonly properties: Record<string, unknown>;
      }[];
    };
  };
  // 1,000 single-att guns each sharing a distinct attachment from P -> 1,000 partition classes inside P.
  const smallModels = pGunModel.gun.attachments.map((att, i) => ({
    ...heavyGuns.baseGunAtomModel,
    id: `${prefix}_sm_model_${i}`,
    collision: heavyGuns.baseAttachAtomModel.collision,
    gun: {
      ...heavyGuns.baseGunModel.gun!,
      attachmentSlots: [pGunModel.gun.attachmentSlots[i]!],
      attachments: [{ ...att, node: templateNode, mountedAt: pGunModel.gun.attachmentSlots[i]!.id }],
      compatibility: undefined,
      compatibilityPairs: undefined,
    },
  }));
  const smallItems = smallModels.map((_m, i) => ({
    id: `${prefix}_sm_gun_${i}`,
    name: `SG${i}`,
    category: 'weapon' as const,
    weight: 500,
    size: heavyGuns.firearmDonor.size,
    firearm: heavyGuns.firearmDonor.firearm,
    workInProgress: false,
    model: `${prefix}_sm_model_${i}`,
  }));
  const bpCount = 4;
  const debrisCount = 996;
  const partBlueprints = Array.from({ length: bpCount }, (_b, k) => ({
    id: `${prefix}_bp_${k}`,
    slots: [
      {
        id: 'slot_p',
        name: 'P',
        accepts: [pGunId],
        initial: { item: pGunId, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      },
      {
        id: 'slot_g',
        name: 'G',
        accepts: [`${prefix}_sm_gun_${k}`],
        initial: { item: `${prefix}_sm_gun_${k}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      },
    ],
  }));
  const furniture: {
    readonly id: string;
    readonly name: string;
    readonly size: [number, number, number];
    readonly color: string;
    readonly massKg: number;
    readonly breach: ReturnType<typeof fixtureBreach>;
    readonly material: string;
    readonly takeApart: { readonly parts: string };
    readonly window: ReturnType<typeof buildWindowSpec>;
    readonly ruin: { readonly debris: { readonly item: string; readonly count: number }[] };
  }[] = [];
  for (let k = 0; k < bpCount; k += 1) {
    for (let j = 0; j < debrisCount; j += 1) {
      const idx = k * debrisCount + j;
      furniture.push({
        id: `${prefix}_furn_${idx}`,
        name: `PF${idx}`,
        size: [2, 2, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_bp_${k}` },
        window: buildWindowSpec(pGunId, soundId),
        ruin: { debris: [{ item: `${prefix}_sm_gun_${bpCount + j}`, count: 1 }] },
      });
    }
  }
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: heavyGuns.sounds,
      models: [...heavyGuns.models, ...smallModels],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R26 F2 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...heavyGuns.attachItems,
        pGun,
        ...smallItems,
      ],
      partBlueprints,
      furniture,
    },
  };
  const sourceA = {
    source: `${prefix}-a.json`,
    data: {
      recipes: furniture.map((f, idx) => ({
        id: `${prefix}_place_${idx}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: f.id, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  const sourceB = {
    source: `${prefix}-b.json`,
    data: {
      recipes: Array.from({ length: 4100 }, (_r, i) => ({
        id: `${prefix}_b_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: pGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  return {
    ab: buildRegistry([baseSupportSource, support, sourceA, sourceB]),
    ba: buildRegistry([baseSupportSource, support, sourceB, sourceA]),
  };
}

export function measureSecondLayerExcludedPartitionAttribution(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly heavyGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
}) {
  const { baseSupportSource, heavyGuns } = spec;
  const prefix = 'fixture_r27_f1';
  const soundId = (heavyGuns.sounds[0] as { readonly id: string }).id;
  const pGunId = (heavyGuns.gunItems[0] as { readonly id: string }).id;
  const templateNode = heavyGuns.baseGunModel.gun!.attachments![0]!.node;
  const pGunModel = heavyGuns.models[0] as {
    readonly gun: {
      readonly attachmentSlots: readonly { readonly id: string }[];
      readonly attachments: readonly {
        readonly id: string;
        readonly kind: string;
        readonly mount: string;
        readonly mountFrame: unknown;
        readonly properties: Record<string, unknown>;
      }[];
    };
  };
  // Distinct model H carrying the same 1,000 attachments as P so H is absent from primary P yet duplicated across
  // both extra layers ([H, A_i] and [H, B_j]).
  const hModelId = `${prefix}_h_model`;
  const hModel = { ...(heavyGuns.models[0] as Record<string, unknown>), id: hModelId };
  const hGunId = `${prefix}_h_gun`;
  const hGun = {
    ...(heavyGuns.gunItems[0] as Record<string, unknown>),
    id: hGunId,
    name: 'HG0',
    model: hModelId,
  };
  const shardCount = 998;
  const debrisCount = 2;
  const smallModels = pGunModel.gun.attachments.map((att, i) => ({
    ...heavyGuns.baseGunAtomModel,
    id: `${prefix}_sm_model_${i}`,
    collision: heavyGuns.baseAttachAtomModel.collision,
    gun: {
      ...heavyGuns.baseGunModel.gun!,
      attachmentSlots: [pGunModel.gun.attachmentSlots[i]!],
      attachments: [{ ...att, node: templateNode, mountedAt: pGunModel.gun.attachmentSlots[i]!.id }],
      compatibility: undefined,
      compatibilityPairs: undefined,
    },
  }));
  const smallItems = smallModels.map((_m, i) => ({
    id: `${prefix}_sm_gun_${i}`,
    name: `SM${i}`,
    category: 'weapon' as const,
    weight: 500,
    size: heavyGuns.firearmDonor.size,
    firearm: heavyGuns.firearmDonor.firearm,
    workInProgress: false,
    model: `${prefix}_sm_model_${i}`,
    ...(i < shardCount ? { consumable: { capacity: 10 } } : {}),
  }));
  const shardItems = Array.from({ length: shardCount }, (_s, i) => ({
    id: `${prefix}_shard_${i}`,
    name: `SH${i}`,
    category: 'weapon' as const,
    weight: 1000,
    size: heavyGuns.firearmDonor.size,
    firearm: heavyGuns.firearmDonor.firearm,
    workInProgress: false,
    groundHazard: 'sharp' as const,
    model: hModelId,
    consumableSlot: {
      accepts: [`${prefix}_sm_gun_${i}`],
      comesWith: `${prefix}_sm_gun_${i}`,
      swapSimSeconds: 5,
      drainPerGameHour: 1,
    },
  }));
  const furniture: {
    readonly id: string;
    readonly name: string;
    readonly size: [number, number, number];
    readonly color: string;
    readonly massKg: number;
    readonly breach: ReturnType<typeof fixtureBreach>;
    readonly material: string;
    readonly takeApart: { readonly parts: string };
    readonly window: ReturnType<typeof buildWindowSpec>;
    readonly ruin: { readonly debris: { readonly item: string; readonly count: number }[] };
  }[] = [];
  for (let i = 0; i < shardCount; i += 1) {
    for (let j = 0; j < debrisCount; j += 1) {
      const idx = i * debrisCount + j;
      furniture.push({
        id: `${prefix}_furn_${idx}`,
        name: `PF${idx}`,
        size: [2, 2, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_bp_p` },
        window: buildWindowSpec(`${prefix}_shard_${i}`, soundId),
        ruin: {
          debris: [
            { item: hGunId, count: 1 },
            { item: `${prefix}_sm_gun_${shardCount + j}`, count: 1 },
          ],
        },
      });
    }
  }
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: heavyGuns.sounds,
      models: [...heavyGuns.models, hModel, ...smallModels],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R27 F1 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...heavyGuns.attachItems,
        ...heavyGuns.gunItems,
        hGun,
        ...smallItems,
        ...shardItems,
      ],
      partBlueprints: [
        {
          id: `${prefix}_bp_p`,
          slots: [
            {
              id: 'slot_p',
              name: 'P',
              accepts: [pGunId],
              initial: { item: pGunId, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            },
          ],
        },
      ],
      furniture,
    },
  };
  const sourceA = {
    source: `${prefix}-a.json`,
    data: {
      recipes: furniture.map((f, idx) => ({
        id: `${prefix}_place_${idx}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: f.id, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  const sourceB = {
    source: `${prefix}-b.json`,
    data: {
      recipes: Array.from({ length: 2100 }, (_r, i) => ({
        id: `${prefix}_b_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: pGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  return {
    ab: buildRegistry([baseSupportSource, support, sourceA, sourceB]),
    ba: buildRegistry([baseSupportSource, support, sourceB, sourceA]),
  };
}

export function measureConditionalPrimaryBasePartitionAttribution(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly heavyGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly prefix?: string | undefined;
  readonly budgetDrainSmallGroupCount?: number | undefined;
  readonly debrisItemCount?: number | undefined;
  readonly competitorRecipeCount?: number | undefined;
}) {
  const {
    baseSupportSource,
    heavyGuns,
    prefix = 'fixture_r28_f1',
    budgetDrainSmallGroupCount = 0,
    debrisItemCount = 0,
    competitorRecipeCount = 2800,
  } = spec;
  const soundId = (heavyGuns.sounds[0] as { readonly id: string }).id;
  const pGunId = (heavyGuns.gunItems[0] as { readonly id: string }).id;
  const attIds = (heavyGuns.attachItems as readonly { readonly id: string }[]).map((item) => item.id);
  const templateNode = heavyGuns.baseGunModel.gun!.attachments![0]!.node;
  const pGunModel = heavyGuns.models[0] as {
    readonly gun: {
      readonly attachmentSlots: readonly { readonly id: string }[];
      readonly attachments: readonly {
        readonly id: string;
        readonly kind: string;
        readonly mount: string;
        readonly mountFrame: unknown;
        readonly properties: Record<string, unknown>;
      }[];
    };
  };
  // Distinct model H carrying the exact same 1,000 attachments as P so stamping H over active P adds 0 classes.
  const hModelId = `${prefix}_h_model`;
  const hModel = { ...(heavyGuns.models[0] as Record<string, unknown>), id: hModelId };
  const hGunId = `${prefix}_h_gun`;
  const hGun = {
    ...(heavyGuns.gunItems[0] as Record<string, unknown>),
    id: hGunId,
    name: 'HG0',
    groundHazard: 'sharp' as const,
    model: hModelId,
  };
  // 1,000 single-attachment models yielded by a salvage item split P/H's attachments into 1,000 separate classes.
  const smallModels = pGunModel.gun.attachments.map((att, i) => ({
    ...heavyGuns.baseGunAtomModel,
    id: `${prefix}_sm_model_${i}`,
    collision: heavyGuns.baseAttachAtomModel.collision,
    gun: {
      ...heavyGuns.baseGunModel.gun!,
      attachmentSlots: [pGunModel.gun.attachmentSlots[i]!],
      attachments: [{ ...att, node: templateNode, mountedAt: pGunModel.gun.attachmentSlots[i]!.id }],
      compatibility: undefined,
      compatibilityPairs: undefined,
    },
  }));
  const smallItems = smallModels.map((_m, i) => ({
    id: `${prefix}_sm_gun_${i}`,
    name: `SM${i}`,
    category: 'weapon' as const,
    weight: 500,
    size: heavyGuns.firearmDonor.size,
    firearm: heavyGuns.firearmDonor.firearm,
    workInProgress: false,
    model: `${prefix}_sm_model_${i}`,
  }));
  const splitterSalvage = {
    id: `${prefix}_splitter`,
    name: 'SP0',
    category: 'misc' as const,
    weight: 2,
    size: [1, 1] as [number, number],
    workInProgress: false,
    salvageTimeGameMinutes: 1,
    salvage: smallItems.map((item) => ({ item: item.id, count: 1 })),
  };
  // Optional distinct single-attachment shard models outside P (each drains 1,002 partition work on bp_heavy),
  // plus one extra placement with `debrisItemCount` ordinary debris items whose overlap+delta scan cannot both fit.
  const extraShardCount = budgetDrainSmallGroupCount + (debrisItemCount > 0 ? 1 : 0);
  const extraShardGuns =
    extraShardCount > 0
      ? buildOneAttGunArrays(`${prefix}_ex`, extraShardCount, heavyGuns, { sharp: true, shortTag: 'EX' })
      : { models: [], items: [] };
  const extraShardItems = extraShardGuns.items;
  const debrisItems = Array.from({ length: debrisItemCount }, (_d, i) => ({
    id: `${prefix}_deb_${i}`,
    name: `DB${i}`,
    category: 'material' as const,
    weight: 1,
    size: [1, 1] as [number, number],
    workInProgress: false,
  }));
  // bp_rep has P alone (placed once, sorts first -> repPrimary); bp_heavy has P + all 1,000 explicit attachment items
  // (same component signature as bp_rep, placed 2,699 times -> 2,699,000 skipped base checks if charged upfront).
  const partBlueprints = [
    {
      id: `${prefix}_bp_rep`,
      slots: [
        {
          id: 'slot_p',
          name: 'P',
          accepts: [pGunId],
          initial: { item: pGunId, condition: [0.8, 1] as [number, number] },
          service: { timeGameMinutes: 1 },
        },
      ],
    },
    {
      id: `${prefix}_bp_heavy`,
      slots: [
        {
          id: 'slot_p',
          name: 'P',
          accepts: [pGunId],
          initial: { item: pGunId, condition: [0.8, 1] as [number, number] },
          service: { timeGameMinutes: 1 },
        },
        ...attIds.map((attId, i) => ({
          id: `slot_att_${i}`,
          name: `A${i}`,
          accepts: [attId],
          initial: { item: attId, condition: [0.8, 1] as [number, number] },
          service: { timeGameMinutes: 1 },
        })),
      ],
    },
  ];
  const heavyCount = 2699;
  const furniture = [
    {
      id: `aaa_${prefix}_rep`,
      name: 'RP0',
      size: [2, 2, 1] as [number, number, number],
      color: '#808080',
      massKg: 5,
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
      takeApart: { parts: `${prefix}_bp_rep` },
      window: buildWindowSpec(hGunId, soundId),
    },
    ...Array.from({ length: heavyCount }, (_f, i) => ({
      id: `bbb_${prefix}_heavy_${String(i).padStart(4, '0')}`,
      name: `HV${i}`,
      size: [2, 2, 1] as [number, number, number],
      color: '#808080',
      massKg: 5,
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
      takeApart: { parts: `${prefix}_bp_heavy` },
      window: buildWindowSpec(hGunId, soundId),
    })),
    ...Array.from({ length: budgetDrainSmallGroupCount }, (_f, i) => ({
      id: `ccc_${prefix}_drain_${String(i).padStart(4, '0')}`,
      name: `DR${i}`,
      size: [2, 2, 1] as [number, number, number],
      color: '#808080',
      massKg: 5,
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
      takeApart: { parts: `${prefix}_bp_heavy` },
      window: buildWindowSpec(`${prefix}_ex_gun_${i}`, soundId),
    })),
    ...(debrisItemCount > 0
      ? [
          {
            id: `ddd_${prefix}_debris`,
            name: 'DBH0',
            size: [2, 2, 1] as [number, number, number],
            color: '#808080',
            massKg: 5,
            breach: fixtureBreach(),
            material: FIXTURE_MATERIAL,
            takeApart: { parts: `${prefix}_bp_heavy` },
            window: buildWindowSpec(`${prefix}_ex_gun_${budgetDrainSmallGroupCount}`, soundId),
            ruin: { debris: debrisItems.map((item) => ({ item: item.id, count: 1 })) },
          },
        ]
      : []),
  ];
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: heavyGuns.sounds,
      models: [...heavyGuns.models, hModel, ...smallModels, ...extraShardGuns.models],
      items: [
        {
          id: `${prefix}_raw`,
          name: `${prefix} Raw`,
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...heavyGuns.attachItems,
        ...heavyGuns.gunItems,
        hGun,
        ...smallItems,
        splitterSalvage,
        ...extraShardItems,
        ...debrisItems,
      ],
      partBlueprints,
      furniture,
    },
  };
  const sourceA = {
    source: `${prefix}-a.json`,
    data: {
      recipes: furniture.map((f, idx) => ({
        id: `${prefix}_place_${idx}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: f.id, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  const sourceB = {
    source: `${prefix}-b.json`,
    data: {
      recipes: Array.from({ length: competitorRecipeCount }, (_r, i) => ({
        id: `${prefix}_b_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: pGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  return {
    ab: buildRegistry([baseSupportSource, support, sourceA, sourceB]),
    ba: buildRegistry([baseSupportSource, support, sourceB, sourceA]),
  };
}

export function measureDeterministicPrewarmOrder(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly guns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
}) {
  const { baseSupportSource, guns } = spec;
  const prefix = 'fixture_r26_f3';
  const modelCount = 67;
  const templateNode = guns.baseGunModel.gun!.attachments![0]!.node;
  const batteries = Array.from({ length: modelCount }, (_b, i) => ({
    id: `${prefix}_bat_${String(i).padStart(2, '0')}`,
    name: `BT${i}`,
    category: 'material' as const,
    weight: 1,
    size: [1, 1] as [number, number],
    workInProgress: false,
    consumable: { capacity: 10 },
  }));
  const holderSlots = batteries.map((_b, i) => ({
    id: `${prefix}_hslot_${i}`,
    mount: 'muzzle' as const,
    position: [0, 0, 0.3] as [number, number, number],
    direction: [0, 0, 1] as [number, number, number],
    up: [0, 1, 0] as [number, number, number],
  }));
  const holderMetas = batteries.map((_b, i) => ({
    id: `${prefix}_hatt_${i}`,
    kind: 'muzzle-device' as const,
    mount: 'muzzle' as const,
    mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
    properties: {},
  }));
  const holderModels = [
    ...holderMetas.map((meta, i) => ({
      ...guns.baseAttachAtomModel,
      id: `${prefix}_hatt_model_${i}`,
      gun: { attachment: meta },
    })),
    {
      ...guns.baseGunAtomModel,
      id: `${prefix}_holder_model`,
      collision: guns.baseAttachAtomModel.collision,
      gun: {
        ...guns.baseGunModel.gun!,
        attachmentSlots: holderSlots,
        attachments: holderSlots.map((slot, i) => ({
          ...holderMetas[i]!,
          node: templateNode,
          mountedAt: slot.id,
        })),
        compatibility: undefined,
        compatibilityPairs: undefined,
      },
    },
  ];
  const holderItems = holderMetas.map((_m, i) => ({
    id: `${prefix}_hatt_item_${i}`,
    name: `HA${i}`,
    category: 'misc' as const,
    weight: 5,
    size: [1, 1] as [number, number],
    workInProgress: false,
    model: `${prefix}_hatt_model_${i}`,
    consumableSlot: {
      accepts: [batteries[i]!.id],
      comesWith: batteries[i]!.id,
      swapSimSeconds: 5,
      drainPerGameHour: 1,
    },
  }));
  const variants = Array.from({ length: modelCount }, (_v, i) => ({
    id: `${prefix}_var_${String(i).padStart(2, '0')}`,
    name: `VR${i}`,
    category: 'weapon' as const,
    weight: 1000,
    size: guns.firearmDonor.size,
    firearm: guns.firearmDonor.firearm,
    workInProgress: false,
    model: `${prefix}_model_${i}`,
    consumableSlot: {
      accepts: [batteries[i]!.id],
      comesWith: batteries[i]!.id,
      swapSimSeconds: 5,
      drainPerGameHour: 1,
    },
  }));
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: guns.sounds,
      models: [...guns.models, ...holderModels],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R26 F3 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...guns.attachItems,
        ...batteries,
        ...holderItems,
        ...variants,
      ],
    },
  };
  const makeHalf = (label: string, start: number, end: number) => ({
    source: `${prefix}-${label}.json`,
    data: {
      items: Array.from({ length: end - start }, (_x, offset) => {
        const i = start + offset;
        return {
          id: `${prefix}_salv_${String(i).padStart(2, '0')}`,
          name: `SV${i}`,
          category: 'misc' as const,
          weight: 2,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: `${prefix}_var_${String(i).padStart(2, '0')}`, count: 1 }],
        };
      }),
    },
  });
  const srcA = makeHalf('a', 0, 34);
  const srcB = makeHalf('b', 34, modelCount);
  const pushOver = {
    source: `${prefix}-push.json`,
    data: {
      recipes: Array.from({ length: 300 }, (_r, i) => ({
        id: `${prefix}_push_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: `${prefix}_var_00`, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };

  const runOrdered = (sources: Parameters<typeof buildRegistry>[0]) => {
    const originalSet = Map.prototype.set;
    const ordersByMap = new Map<Map<unknown, unknown>, { readonly seen: Set<string>; readonly order: string[] }>();
    Map.prototype.set = function (key, value) {
      // Match only modelFitted maps (value is a 1,000-entry descendant map), excluding pairDistinctCount (size 1).
      if (
        typeof key === 'object' &&
        key !== null &&
        'id' in key &&
        typeof (key as { readonly id?: unknown }).id === 'string' &&
        (key as { readonly id: string }).id.startsWith(`${prefix}_model_`) &&
        value instanceof Map &&
        value.size >= 1000
      ) {
        let entry = ordersByMap.get(this);
        if (!entry) {
          entry = { seen: new Set(), order: [] };
          ordersByMap.set(this, entry);
        }
        const { id } = key as { readonly id: string };
        if (!entry.seen.has(id)) {
          entry.seen.add(id);
          entry.order.push(id);
        }
      }
      return originalSet.call(this, key, value);
    };
    try {
      const built = buildRegistry(sources);
      const modelFittedMaps = [...ordersByMap.values()]
        .filter(({ order }) => order.length >= 67)
        .map(({ order }) => order);
      return { built, modelFittedMaps };
    } finally {
      Map.prototype.set = originalSet;
    }
  };

  const ab = runOrdered([baseSupportSource, support, srcA, srcB, pushOver]);
  const ba = runOrdered([baseSupportSource, support, srcB, srcA, pushOver]);
  return { ab: ab.built, ba: ba.built, modelFittedMapsAB: ab.modelFittedMaps, modelFittedMapsBA: ba.modelFittedMaps };
}

export function measureTwoLayerSharedComponentDirectRefinement(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly heavyGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly primaryGuns: {
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
  };
  readonly tripleCount: number;
}) {
  const { baseSupportSource, heavyGuns, primaryGuns, tripleCount } = spec;
  const prefix = `fixture_r26_f4_k${tripleCount}`;
  const soundId = (heavyGuns.sounds[0] as { readonly id: string }).id;
  const hGunId = (heavyGuns.gunItems[0] as { readonly id: string }).id;
  const hModelId = (heavyGuns.gunItems[0] as { readonly model: string }).model;
  const hAtt0Id = (heavyGuns.attachItems[0] as { readonly id: string }).id;
  const qGunIds = (primaryGuns.gunItems as readonly { readonly id: string }[]).map((g) => g.id);

  // Each triple gets distinct A_i (debris) and B_i (shard) while sharing bp_q, so bp_q wins primary by reuse savings
  // and both extra layers ([H, A_i] and [H, B_i]) share H outside the primary.
  const smallGuns = buildOneAttGunArrays(`${prefix}_sm`, tripleCount * 2, heavyGuns, { shortTag: 'D' });
  const shardItems = Array.from({ length: tripleCount }, (_s, i) => ({
    id: `${prefix}_shard_${i}`,
    name: `SH${i}`,
    category: 'weapon' as const,
    weight: 1000,
    size: heavyGuns.firearmDonor.size,
    firearm: heavyGuns.firearmDonor.firearm,
    workInProgress: false,
    groundHazard: 'sharp' as const,
    model: hModelId,
    consumableSlot: {
      accepts: [`${prefix}_sm_gun_${i * 2 + 1}`],
      comesWith: `${prefix}_sm_gun_${i * 2 + 1}`,
      swapSimSeconds: 5,
      drainPerGameHour: 1,
    },
  }));

  const skipper = buildModelPartitionSkipper(prefix, heavyGuns, 5, 105);
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: heavyGuns.sounds,
      models: [...heavyGuns.models, ...primaryGuns.models, ...smallGuns.models, ...skipper.models],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R26 F4 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        {
          id: `${prefix}_token`,
          name: 'R26 F4 Token',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...retagItemNames(heavyGuns.attachItems, 'FA'),
        ...retagItemNames(heavyGuns.gunItems, 'FG'),
        ...retagItemNames(primaryGuns.attachItems, 'QA'),
        ...retagItemNames(primaryGuns.gunItems, 'QG'),
        ...smallGuns.items.map((item) => ({ ...item, consumable: { capacity: 10 } })),
        ...shardItems,
        ...skipper.items,
      ],
      partBlueprints: [
        {
          id: `${prefix}_bp_q`,
          slots: qGunIds.map((id, s) => ({
            id: `slot_${s}`,
            name: `Q${s}`,
            accepts: [id],
            initial: { item: id, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          })),
        },
      ],
      furniture: Array.from({ length: tripleCount }, (_f, idx) => ({
        id: `${prefix}_furn_${idx}`,
        name: `F4_${idx}`,
        size: [2, 2, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_bp_q` },
        window: buildWindowSpec(`${prefix}_shard_${idx}`, soundId),
        ruin: {
          debris: [
            { item: hGunId, count: 1 },
            { item: `${prefix}_sm_gun_${idx * 2}`, count: 1 },
            { item: hAtt0Id, count: 1 },
          ],
        },
      })),
    },
  };
  const aPadCount = 260 - tripleCount * 2;
  const sourceA = {
    source: `${prefix}-a.json`,
    data: {
      recipes: [
        ...Array.from({ length: tripleCount }, (_f, idx) => ({
          id: `${prefix}_place_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `${prefix}_furn_${idx}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
        ...Array.from({ length: aPadCount }, (_r, i) => ({
          id: `${prefix}_a_pad_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: qGunIds[0]!, count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
      ],
    },
  };
  const sourceB = {
    source: `${prefix}-b.json`,
    data: {
      recipes: [
        ...Array.from({ length: 259 }, (_r, i) => ({
          id: `${prefix}_b_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: qGunIds[0]!, count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
        ...Array.from({ length: 250 }, (_r, i) => ({
          id: `${prefix}_b_tok_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: `${prefix}_token`, count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
      ],
    },
  };

  const originalMapKeys = Map.prototype.keys;
  let hMapKeysCalls = 0;
  Map.prototype.keys = function () {
    // H's component map has exactly 1,000 attachments (excluding skipper models which add hub_att_item -> size 1,001).
    if (this.size === 1000 && this.has(hAtt0Id)) {
      hMapKeysCalls += 1;
    }
    return originalMapKeys.call(this);
  };
  try {
    return {
      prefix,
      tripleCount,
      built: buildRegistry([baseSupportSource, support, ...skipper.sources, sourceA, sourceB]),
      hMapKeysCalls,
    };
  } finally {
    Map.prototype.keys = originalMapKeys;
  }
}

function isFiveGunChunkKey(key: unknown): boolean {
  return (
    typeof key === 'object' &&
    key !== null &&
    'chunkId' in key &&
    'lowerEntries' in key &&
    'components' in key &&
    Array.isArray((key as { readonly components?: unknown }).components) &&
    (key as { readonly components: readonly unknown[] }).components.length === 5
  );
}

function isDagNodeList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    typeof value[0] === 'object' &&
    value[0] !== null &&
    'nodeIdx' in value[0]
  );
}

export function measureRubbleUncertaintyBuild(sources: Parameters<typeof buildRegistry>[0]) {
  const originalSet = Map.prototype.set;
  const rubbleConsumerMaps = new Set<Map<unknown, unknown>>();
  let rubbleConsumerWrites = 0;
  let dagChunkNodeSets = 0;
  Map.prototype.set = function (key, value) {
    if (isFiveGunChunkKey(key)) {
      if (value instanceof Map) {
        rubbleConsumerMaps.add(value);
      } else if (isDagNodeList(value)) {
        dagChunkNodeSets += 1;
      }
    }
    if (rubbleConsumerMaps.has(this)) {
      rubbleConsumerWrites += 1;
    }
    return originalSet.call(this, key, value);
  };
  try {
    return {
      built: buildRegistry(sources),
      rubbleConsumerMapCount: rubbleConsumerMaps.size,
      rubbleConsumerWrites,
      dagChunkNodeSets,
    };
  } finally {
    Map.prototype.set = originalSet;
  }
}
