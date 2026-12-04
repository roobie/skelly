import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import { compareCodeUnits } from '../packages/engine/src/core/codeUnitOrder.ts';
import { formatJson } from './jsonnet/compile.mjs';

const METADATA_PATH = 'presentation/item-materials.json';
const MOD_ROOTS = ['packages/deadvox/mods', 'packages/mods'];
/** skelly-assets' built files, one directory per pack id; see `packages/deadvox/src/product/externalRoot.ts`. */
const EXTERNAL_ROOT = 'packages/skelly-assets/built';
const repository = resolve(import.meta.dirname, '..');

/**
 * The glTF JSON fields the metadata reads.
 * @typedef {object} GltfJson
 * @property {{ primitives: { material?: number, attributes?: {POSITION?: number}, extras?: { piece?: string } }[] }[]} [meshes]
 * @property {{min?: number[], max?: number[]}[]} [accessors]
 * @property {{mesh?: number, children?: number[], matrix?: number[], translation?: number[], rotation?: number[], scale?: number[]}[]} [nodes]
 * @property {{ name?: string, extras?: { materialId?: string } }[]} [materials]
 */
/** @typedef {{ materials: (string | null)[], pieces?: string[], bounds?: {min: number[], max: number[]} }} ModelMetadata */

/** @param {GltfJson} gltf @param {number} mesh @param {Matrix4} transform @param {Box3} bounds */
const mergeMeshBounds = (gltf, mesh, transform, bounds) => {
  const primitives = gltf.meshes?.[mesh]?.primitives;
  if (!primitives) {
    throw new Error('Missing model mesh');
  }
  for (const primitive of primitives) {
    const accessorIndex = primitive.attributes?.POSITION;
    const accessor = accessorIndex === undefined ? undefined : gltf.accessors?.[accessorIndex];
    if (accessor?.min && accessor.max) {
      bounds.union(
        new Box3(new Vector3().fromArray(accessor.min), new Vector3().fromArray(accessor.max)).applyMatrix4(transform),
      );
    }
  }
};

/** @param {GltfJson} gltf */
const drawnBounds = (gltf) => {
  const bounds = new Box3();
  const childIds = new Set((gltf.nodes ?? []).flatMap((node) => node.children ?? []));
  /** @param {number} index @param {Matrix4} parent */
  const visit = (index, parent) => {
    const node = gltf.nodes?.[index];
    if (!node) {
      throw new Error('Missing model node');
    }
    const local = node.matrix
      ? new Matrix4().fromArray(node.matrix)
      : new Matrix4().compose(
          new Vector3().fromArray(node.translation ?? [0, 0, 0]),
          new Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]),
          new Vector3().fromArray(node.scale ?? [1, 1, 1]),
        );
    const transform = parent.clone().multiply(local);
    if (node.mesh !== undefined) {
      mergeMeshBounds(gltf, node.mesh, transform, bounds);
    }
    for (const child of node.children ?? []) {
      visit(child, transform);
    }
  };
  for (let index = 0; index < (gltf.nodes?.length ?? 0); index++) {
    if (!childIds.has(index)) {
      visit(index, new Matrix4());
    }
  }
  return bounds.isEmpty() ? undefined : { min: bounds.min.toArray(), max: bounds.max.toArray() };
};

/** @param {string} repositoryRoot */
const modDirectories = (repositoryRoot) =>
  MOD_ROOTS.flatMap((root) => {
    const directory = resolve(repositoryRoot, root);
    return existsSync(directory)
      ? readdirSync(directory, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => resolve(directory, entry.name))
      : [];
  }).sort();

/**
 * A mod's pack id, which also names its directory under the external root.
 * @param {string} base
 * @returns {string}
 */
const packId = (base) => {
  const manifest = resolve(base, 'pack/manifest.json');
  return existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).id : basename(base);
};

/** @param {string} directory */
const glbFiles = (directory) =>
  existsSync(directory) ? readdirSync(directory).filter((file) => file.endsWith('.glb')) : [];

/**
 * Its pack's top-level models, from the mod and from the pack's external namespace, as the game resolves either root
 * by the same logical path; one found in both is an error, as it is for the pack reader.
 * @param {string} base
 * @param {string} repositoryRoot
 */
const modelMetadata = (base, repositoryRoot) => {
  const local = resolve(base, 'assets/models');
  const external = resolve(repositoryRoot, EXTERNAL_ROOT, packId(base), 'assets/models');
  const owned = glbFiles(local).map((file) => ({ file, directory: local }));
  const built = glbFiles(external).map((file) => ({ file, directory: external }));
  const files = [...owned, ...built].sort((left, right) => compareCodeUnits(left.file, right.file));
  /** @type {Record<string, ModelMetadata>} */
  const metadata = {};
  for (const { file, directory } of files) {
    const key = `assets/models/${file}`;
    if (key in metadata) {
      throw new Error(`${base}: file found in both roots ${key}`);
    }
    const bytes = readFileSync(resolve(directory, file));
    /** @type {GltfJson} */
    const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
    const pieces = [
      ...new Set(
        (gltf.meshes ?? []).flatMap((mesh) => mesh.primitives.flatMap((primitive) => primitive.extras?.piece ?? [])),
      ),
    ].sort(compareCodeUnits);
    const bounds = drawnBounds(gltf);
    metadata[key] = {
      ...(bounds && { bounds }),
      materials: [
        ...(gltf.materials ?? []).map((material) => material.extras?.materialId ?? material.name ?? null),
        ...(gltf.meshes?.some((mesh) => mesh.primitives.some((primitive) => primitive.material === undefined))
          ? [null]
          : []),
      ],
      ...(pieces.length > 0 && { pieces }),
    };
  }
  return files.length > 0 ? metadata : undefined;
};

/** Each mod owns one metadata file over its own models, so a model move cannot leave its row in another mod. */
export const syncItemModelMetadata = ({ check = false, repositoryRoot = repository } = {}) => {
  for (const base of modDirectories(repositoryRoot)) {
    const file = resolve(base, METADATA_PATH);
    const metadata = modelMetadata(base, repositoryRoot);
    const present = existsSync(file);
    const output = metadata && formatJson(JSON.stringify(metadata), file);
    if (check) {
      if (output === undefined ? present : !present || readFileSync(file, 'utf8') !== output) {
        throw new Error(`Item model metadata is stale in ${base}; run node tools/item-model-metadata.mjs`);
      }
    } else if (output === undefined) {
      rmSync(file, { force: true });
    } else {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, output);
    }
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  syncItemModelMetadata({ check: process.argv.includes('--check') });
}
