import type { ItemDef, ModelDef, Registry } from '@skelly/engine/content';

export type FixtureAttachment = NonNullable<NonNullable<ModelDef['gun']>['attachment']>;
export type FixtureFittedAttachment = NonNullable<NonNullable<ModelDef['gun']>['attachments']>[number];

/**
 * The first firearm item whose model certifies an attachment item matching `wanted` on at least one slot (and, given
 * `defaults`, ships with or without default attachments), so a test exercising that attachment does not pin which gun
 * the roster happens to dress with it.
 */
const findFirearmCertifying = (
  registry: Registry,
  wanted: (item: ItemDef) => boolean,
  defaults: boolean | undefined,
): string | undefined => {
  const certified = new Set(
    [...registry.items.values()].flatMap((item) => {
      const attachment = item.model === undefined ? undefined : registry.models.get(item.model)?.gun?.attachment;
      return attachment && wanted(item) ? [attachment.id] : [];
    }),
  );
  const firearm = [...registry.items.values()].find((item) => {
    const gun = item.model === undefined ? undefined : registry.models.get(item.model)?.gun;
    return (
      (defaults === undefined || defaults === Boolean(gun?.attachments?.length)) &&
      Object.values(gun?.compatibility ?? {}).some((ids) => ids.some((id) => certified.has(id)))
    );
  });
  return firearm?.id;
};

const required = (firearm: string | undefined, description: string): string => {
  if (!firearm) {
    throw new Error(`Base content needs a firearm that certifies ${description}`);
  }
  return firearm;
};

const certifiedWith = (attachment: string, defaults: boolean | undefined): string =>
  defaults === undefined ? attachment : `${attachment} and ships ${defaults ? 'with' : 'without'} default attachments`;

/**
 * A firearm certifying some attachment of `kind` (an optic, a suppressor, a flashlight mount); `defaults` asks for one
 * that ships with default attachments (`true`), or with no default attachments at all (`false`).
 */
export const firearmCertifying = (
  registry: Registry,
  kind: string,
  { defaults }: { defaults?: boolean } = {},
): string =>
  required(
    findFirearmCertifying(
      registry,
      (item) => registry.models.get(item.model ?? '')?.gun?.attachment?.kind === kind,
      defaults,
    ),
    certifiedWith(`a ${kind}`, defaults),
  );

/** A firearm certifying the attachment item `itemType` itself; `defaults` as for `firearmCertifying`. */
export const firearmCertifyingItem = (
  registry: Registry,
  itemType: string,
  { defaults }: { defaults?: boolean } = {},
): string =>
  required(
    findFirearmCertifying(registry, (item) => item.id === itemType, defaults),
    certifiedWith(itemType, defaults),
  );

/** The first firearm whose model ships fitted with default attachments, so a test can remove or replace one. */
export const firearmWithDefaults = (registry: Registry): ItemDef => {
  const firearm = [...registry.items.values()].find(
    (item) => item.model !== undefined && registry.models.get(item.model)?.gun?.attachments?.length,
  );
  if (!firearm) {
    throw new Error('Base content needs a firearm with a default attachment');
  }
  return firearm;
};

/** Whether any firearm certifies the attachment item `itemType`; an attachment no gun takes cannot be fitted in a test. */
export const isCertifiedAnywhere = (registry: Registry, itemType: string): boolean =>
  findFirearmCertifying(registry, (item) => item.id === itemType, undefined) !== undefined;

export const withDefaultAttachment = (
  base: Registry,
  firearmType: string,
  attachmentType: string,
  attachmentOverride?: FixtureAttachment,
) => {
  const registry: Registry = {
    ...base,
    items: new Map(base.items),
    models: new Map(base.models),
  };
  const firearmDef = registry.items.get(firearmType);
  const firearmModelId = firearmDef?.model;
  const firearmModel = firearmModelId === undefined ? undefined : registry.models.get(firearmModelId);
  const attachmentDef = registry.items.get(attachmentType);
  const attachmentModelId = attachmentDef?.model;
  const attachmentModel = attachmentModelId === undefined ? undefined : registry.models.get(attachmentModelId);
  const attachment = attachmentOverride ?? attachmentModel?.gun?.attachment;
  if (!(firearmModelId && firearmModel && attachmentModelId && attachmentModel && attachment)) {
    throw new Error('Fixture firearm or attachment model is missing');
  }
  const slot = firearmModel.gun?.attachmentSlots?.find(({ mount }) => mount === attachment.mount);
  if (!slot) {
    throw new Error('Fixture firearm has no exported slot for the attachment mount');
  }
  const fitted: FixtureFittedAttachment = { ...attachment, node: 'fixture-attachment-node', mountedAt: slot.id };
  registry.models.set(attachmentModelId, { ...attachmentModel, gun: { ...attachmentModel.gun, attachment } });
  registry.models.set(firearmModelId, {
    ...firearmModel,
    gun: { ...firearmModel.gun, attachments: [...(firearmModel.gun?.attachments ?? []), fitted] },
  });
  return { registry, fitted, slot, itemType: attachmentType };
};

export const withDefaultMountedLight = (base: Registry, firearmType: string, lightType: string) => {
  const firearmModel = base.models.get(base.items.get(firearmType)?.model ?? '');
  const sourceLight = base.items.get(lightType);
  const mountItem = base.items.get('tactical_flashlight_mount');
  const mountModel = mountItem?.model === undefined ? undefined : base.models.get(mountItem.model);
  const exportedAttachment = mountModel?.gun?.attachment;
  const attachment = exportedAttachment && { ...exportedAttachment, id: 'fixture-mounted-light' };
  const slot = firearmModel?.gun?.attachmentSlots?.find(({ mount }) => mount === attachment?.mount);
  if (!(slot && sourceLight && mountModel && attachment)) {
    throw new Error('Fixture firearm, powered light, or exported rail mount is missing');
  }
  const fixtureType = 'fixture_mounted_light';
  const fixtureModelId = 'fixture_mounted_light';
  const fixtureRegistry: Registry = {
    ...base,
    items: new Map(base.items).set(fixtureType, {
      ...sourceLight,
      id: fixtureType,
      name: 'Fixture mounted light',
      weight: 250,
      model: fixtureModelId,
    }),
    models: new Map(base.models).set(fixtureModelId, { ...mountModel, id: fixtureModelId }),
  };
  return withDefaultAttachment(fixtureRegistry, firearmType, fixtureType, attachment);
};
