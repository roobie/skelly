import process from 'node:process';
import { type ActorFigureFiles, actorFigureKey, type ContentSource, type Registry } from '@skelly/engine/content';
import { actorFigureKeyParts } from '@skelly/engine/internal/core/schema/actors.ts';
import { admitPacks, selectFolderClosure } from '@skelly/engine/packs';
import {
  readAvailablePacks,
  readBundledPacks,
  readStackActorFigureFiles,
  readStackContentFiles,
  readStackContentSources,
} from '../tools/readBundledPacks.ts';

const DEFAULT_STACK = 'skelly.deadvox';

export const baseContentFiles = () => readStackContentFiles(process.cwd(), DEFAULT_STACK);

export const baseContentSources = () => readStackContentSources(process.cwd(), DEFAULT_STACK);

/** The stack in admission order, as production builds it: block indices follow this order. */
export const startupContentSources = () => admitPacks(readBundledPacks(process.cwd(), DEFAULT_STACK)).sources;

export const wearSlotsLookSources = (): ContentSource[] => {
  const admitted = admitPacks(
    selectFolderClosure(
      [DEFAULT_STACK, 'skelly.deadvox.scenario.test-house.wear-slots-look'],
      readAvailablePacks(process.cwd()),
      [],
    ),
  );
  if (admitted.issues.length > 0) {
    throw new Error(`Wear-slot look pack admission failed: ${JSON.stringify(admitted.issues)}`);
  }
  return admitted.sources;
};

/** The base stack plus the roads packs, as the roads look's start mod is admitted in the product. */
export const roadsLookSources = (): ContentSource[] => {
  const admitted = admitPacks(
    selectFolderClosure([DEFAULT_STACK, 'skelly.deadvox.scenario.roads-look'], readAvailablePacks(process.cwd()), []),
  );
  if (admitted.issues.length > 0) {
    throw new Error(`Roads look pack admission failed: ${JSON.stringify(admitted.issues)}`);
  }
  return admitted.sources;
};

/** The base stack plus the door-trail look pack, as that start mod is admitted in the product. */
export const doorTrailLookSources = (): ContentSource[] => {
  const admitted = admitPacks(
    selectFolderClosure(
      [DEFAULT_STACK, 'skelly.deadvox.scenario.buildings.door-trail-look'],
      readAvailablePacks(process.cwd()),
      [],
    ),
  );
  if (admitted.issues.length > 0) {
    throw new Error(`Door-trail look pack admission failed: ${JSON.stringify(admitted.issues)}`);
  }
  return admitted.sources;
};

/** The base stack plus the vehicle track's pack, as that start mod is admitted in the product. */
export const vehicleTrackSources = (): ContentSource[] => {
  const admitted = admitPacks(
    selectFolderClosure(
      [DEFAULT_STACK, 'skelly.deadvox.scenario.vehicle-track'],
      readAvailablePacks(process.cwd()),
      [],
    ),
  );
  if (admitted.issues.length > 0) {
    throw new Error(`Vehicle track pack admission failed: ${JSON.stringify(admitted.issues)}`);
  }
  return admitted.sources;
};

const loadedFigures = new Map<string, ActorFigureFiles>();

/**
 * The figure files a registry built from this stack declares, read from the packs that declare them by the
 * shared stack reader the simulation digest also uses. Sessions in one test file share the decoded map of an
 * equal figure row set, so each file decodes the stack's figures once.
 */
export const stackActorFigureFiles = (registry: Registry): ActorFigureFiles => {
  const key = JSON.stringify(
    [...registry.actorFigures.values()].map((row) => [
      row.id,
      row.body,
      row.clips,
      row.mesh,
      registry.contentOrigins.get(`actorFigures:${row.id}`)?.source,
    ]),
  );
  let files = loadedFigures.get(key);
  if (!files) {
    files = readStackActorFigureFiles(process.cwd(), DEFAULT_STACK, registry);
    loadedFigures.set(key, files);
  }
  return files;
};

/**
 * Figure files where each fixture type, a copy of a registered type under its own id, wears that type's figures.
 * Keys are fixture ids and values the registered type ids they copy.
 */
export const withFixtureFigures = (
  files: ActorFigureFiles,
  copies: Readonly<Record<string, string>>,
): ActorFigureFiles => {
  const aliased = new Map(files);
  for (const [fixture, type] of Object.entries(copies)) {
    for (const [key, figure] of files) {
      const parts = actorFigureKeyParts(key);
      if (parts?.type === type) {
        aliased.set(actorFigureKey(fixture, parts.seed), figure);
      }
    }
  }
  return aliased;
};
