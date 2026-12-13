export interface BundledModEntry {
  id: string;
  label: string;
  detail: string;
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** Schema of the bundled mod catalogue; every problem is listed, none is repaired. */
export const bundledModCatalogueIssues = (value: unknown): string[] => {
  const mods = (value as { mods?: unknown } | null)?.mods;
  if (!Array.isArray(mods)) {
    return ['mods must be a list'];
  }
  const issues: string[] = [];
  const seen = new Set<string>();
  mods.forEach((row: unknown, index) => {
    const entry = (row ?? {}) as Record<string, unknown>;
    for (const field of ['id', 'label', 'detail']) {
      if (!isText(entry[field])) {
        issues.push(`mods[${index}].${field} must be a non-empty string`);
      }
    }
    if (isText(entry.id)) {
      if (seen.has(entry.id)) {
        issues.push(`mods[${index}].id "${entry.id}" is duplicated`);
      }
      seen.add(entry.id);
    }
  });
  const { folderMods } = value as { folderMods?: unknown };
  if (folderMods !== undefined) {
    if (!Array.isArray(folderMods)) {
      return [...issues, 'folderMods must be a list'];
    }
    folderMods.forEach((id: unknown, index) => {
      if (!isText(id)) {
        issues.push(`folderMods[${index}] must be a non-empty string`);
      } else if (seen.has(id)) {
        issues.push(`folderMods[${index}] "${id}" is duplicated`);
      } else {
        seen.add(id);
      }
    });
  }
  const { startMods } = value as { startMods?: unknown };
  if (startMods !== undefined) {
    if (!Array.isArray(startMods)) {
      return [...issues, 'startMods must be a list'];
    }
    const folder = new Set(Array.isArray(folderMods) ? folderMods : []);
    startMods.forEach((id: unknown, index) => {
      if (!(isText(id) && folder.has(id))) {
        issues.push(`startMods[${index}] must name a folderMods entry`);
      }
    });
  }
  return issues;
};

export const bundledModCatalogue = (value: unknown): BundledModEntry[] => {
  const issues = bundledModCatalogueIssues(value);
  if (issues.length > 0) {
    throw new Error(`Invalid bundled mod catalogue: ${issues.join('; ')}`);
  }
  return (value as { mods: BundledModEntry[] }).mods;
};

/** The start rows a pack's own content files declare. */
const ownStartRows = (files: readonly { data: unknown }[]): number =>
  files.reduce((count, { data }) => {
    const starts = (data as { starts?: unknown } | null)?.starts;
    return count + (Array.isArray(starts) ? starts.length : 0);
  }, 0);

/**
 * The site launchers' list: the bundled catalogue plus every shipped opt-in folder pack, by its id, and which of
 * those can open a run as its `start-mod` because their own files hold exactly one start row.
 */
export const launcherModCatalogue = (
  value: unknown,
  packs: readonly { manifest: { id: string; optIn?: true | undefined }; files: readonly { data: unknown }[] }[],
): { mods: BundledModEntry[]; folderMods: string[]; startMods: string[] } => {
  const optIn = packs.filter(({ manifest }) => manifest.optIn);
  const catalogue = {
    mods: bundledModCatalogue(value),
    folderMods: optIn.map(({ manifest }) => manifest.id),
    startMods: optIn.filter(({ files }) => ownStartRows(files) === 1).map(({ manifest }) => manifest.id),
  };
  bundledModCatalogue(catalogue);
  return catalogue;
};
