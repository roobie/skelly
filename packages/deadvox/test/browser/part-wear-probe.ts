// What only a real GL context can show of a vehicle part's marks: which samples the production shader covers as the
// strength rises, and which programs the item painter links. Each draws with a renderer of its own, so it runs on a
// render-free page too.

import type { Registry } from '@skelly/engine/content';
import type { Item } from '@skelly/engine/inventory';
import { ItemPictures } from '@skelly/presentation/internal/render/itemPictures.ts';
import { MaterialPatches } from '@skelly/presentation/internal/render/materialPatches.ts';
import { markSurface, partWear, withWearField } from '@skelly/presentation/internal/render/partWear.ts';
import {
  AmbientLight,
  type BufferGeometry,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  WebGLRenderer,
} from 'three';

const SIDE = 64;
/** A plane many patches across, so what is covered does not hang on where a few of them happen to fall. */
const METRES = 4;

/**
 * The sample indices of the plane the marks cover at each of `strengths`, which are bytes. Rim and core are drawn in
 * one colour, so this is their union: it says nothing about either alone.
 */
export const coveredSamples = (strengths: readonly number[]): number[][] => {
  const renderer = new WebGLRenderer({ canvas: document.createElement('canvas') });
  renderer.setSize(SIDE, SIDE, false);
  // The shipped shader with rim and core both red over black and no rub, so red is exactly the covered set.
  const material = new MeshStandardMaterial({ color: 0x00_00_00, roughness: 1 });
  const red = { color: '#ff0000', mix: 1 };
  markSurface(material, {
    rim: red,
    core: red,
    floor: { color: '#000000', mix: 0 },
    chipMetres: 0.031_25,
    patchMetres: 0.25,
    lowBias: 0.6,
    roughness: 0,
    metalness: 0,
    coat: 0,
  });
  const plane = new PlaneGeometry(METRES, METRES);
  const camera = new OrthographicCamera(-METRES / 2, METRES / 2, METRES / 2, -METRES / 2, 0.1, 10);
  camera.position.z = 1;
  const patches = new MaterialPatches();
  patches.add(partWear);
  const pixels = new Uint8Array(SIDE * SIDE * 4);
  const covered = strengths.map((strength) => {
    const mesh = new Mesh<BufferGeometry>(plane, material);
    const geometry = withWearField(mesh, { offsets: [12, 200], band: 0 }, strength);
    mesh.geometry = geometry;
    const scene = new Scene().add(new AmbientLight(0xff_ff_ff, 3), mesh);
    patches.apply(scene);
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    gl.readPixels(0, 0, SIDE, SIDE, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    geometry.dispose();
    return Array.from({ length: SIDE * SIDE }, (_, at) => at).filter((at) => pixels[at * 4]! > 64);
  });
  plane.dispose();
  material.dispose();
  renderer.dispose();
  renderer.forceContextLoss();
  return covered;
};

/** How many programs a new item painter links for each of `items`, and what it drew; their models must be loaded. */
export const linksPerPicture = (
  registry: Registry,
  models: ConstructorParameters<typeof ItemPictures>[1],
  items: readonly Item[],
) => {
  const pictures = new ItemPictures(registry, models, items.length);
  const { prototype } = WebGL2RenderingContext;
  const { linkProgram } = prototype;
  let links = 0;
  prototype.linkProgram = function (this: WebGL2RenderingContext, program) {
    links += 1;
    linkProgram.call(this, program);
  };
  try {
    return items.map((item) => {
      const before = links;
      const picture = pictures.picture(item);
      return { picture, links: links - before };
    });
  } finally {
    prototype.linkProgram = linkProgram;
    pictures.dispose();
  }
};
