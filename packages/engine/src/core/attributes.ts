// Innate attribute values, which characters and creature bodies both hold and save.

import type { Registry } from './content.ts';
import { ATTRIBUTE_AVERAGE } from './modifiers.ts';

/** Innate values for every attribute the content defines, average unless given. */
export const innateAttributes = (
  registry: Registry,
  values: Readonly<Record<string, number>> = {},
): Record<string, number> =>
  Object.fromEntries([...registry.attributes.keys()].map((id) => [id, values[id] ?? ATTRIBUTE_AVERAGE]));

const validAttribute = (value: number | undefined): boolean =>
  value !== undefined && Number.isFinite(value) && value > 0;

/** Whether values name an attribute the content defines, each on the scale. */
export const knownAttributes = (
  registry: Pick<Registry, 'attributes'>,
  values: Readonly<Record<string, number>>,
): boolean => Object.entries(values).every(([id, value]) => registry.attributes.has(id) && validAttribute(value));

/** The saved footprint, not the running registry, distinguishes omissions from additions. */
export const savedAttributesMatch = (
  registry: { attributes: Pick<Registry['attributes'], 'has'> },
  values: Readonly<Record<string, number>>,
  members: readonly string[],
): boolean =>
  Array.isArray(members) &&
  new Set(members).size === members.length &&
  Object.keys(values).length === members.length &&
  members.every((id) => registry.attributes.has(id) && Object.hasOwn(values, id) && validAttribute(values[id]));
