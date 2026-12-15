import { opticApertureDistance } from '@skelly/thing-core/optic-aperture';
import { reticleScale } from '@skelly/thing-core/reticle';
import { Color } from 'three';
import { renderedEngine } from './playTestHandle.ts';

/**
 * @import { OpticLensFrame } from '@skelly/engine/pose'
 * @import { Reticle } from '@skelly/thing-core/reticle'
 */
/** @typedef {typeof globalThis.primaryActionTest} PrimaryActionTest */
/** @typedef {Reticle['primitives'][number]} ReticlePrimitive */
/** @typedef {OpticLensFrame & { reticle: Reticle }} MarkedFrame */
/**
 * One reticle mark as drawn: `ink` sums each nearby pixel's departure from the flat lens image, 0 to 1 a pixel, and
 * `peak` is the largest departure. `inView` says the whole mark lies inside the part of the aperture read.
 * @typedef {{ label: string, inView: boolean, pixels: number, ink: number, peak: number }} ReticleMark
 */
/** @typedef {{ renderScale: number, marks: ReticleMark[] }} ReticleRead */
/** @typedef {{ u: number, v: number, offset: number }} CropPixel */

/** A lens image far brighter than the reticle's dark strokes and unlike its red centre. */
const LENS_IMAGE = new Color(0.8, 0.8, 0.8);
/** How far past a mark's edge, in display pixels, its anti-aliased fringe is read. */
const FRINGE_PIXELS = 2;
/** The share of the aperture radius read; the rim's soft edge is left out. */
const INNER_APERTURE = 0.9;

/**
 * Signed distance from (`x`, `y`) to `primitive`, in reticle units.
 * @param {ReticlePrimitive} primitive
 * @param {number} x
 * @param {number} y
 */
const markDistance = (primitive, x, y) => {
  if (primitive.kind === 'line') {
    const [ax, ay] = primitive.from;
    const [bx, by] = primitive.to;
    const sx = bx - ax;
    const sy = by - ay;
    const t = Math.min(1, Math.max(0, ((x - ax) * sx + (y - ay) * sy) / (sx * sx + sy * sy)));
    return Math.hypot(x - ax - t * sx, y - ay - t * sy) - primitive.width / 2;
  }
  const radial = Math.hypot(x - primitive.center[0], y - primitive.center[1]) - primitive.radius;
  return primitive.kind === 'ring' ? Math.abs(radial) - primitive.width / 2 : radial;
};

/**
 * Names a mark by its shape and place, so a failure says which stroke faded.
 * @param {ReticlePrimitive} primitive
 * @param {number} index
 */
const markLabel = (primitive, index) => {
  if (primitive.kind !== 'line') {
    const [x, y] = primitive.center;
    return `${primitive.kind} ${index}${x === 0 && y === 0 ? ' (centre)' : ''}`;
  }
  const [ax, ay] = primitive.from;
  const [bx, by] = primitive.to;
  const orientation = Math.abs(by - ay) < Math.abs(bx - ax) ? 'horizontal' : 'vertical';
  return `${orientation} line ${index}${Math.max(ay, by) < 0 ? ' (lower)' : ''}`;
};

/**
 * Whether the mark's centreline extremes lie inside the inner aperture, with the reticle centred on the lens: a line's
 * two ends, or a dot's or ring's four axis extremes. Stroke width is left out.
 * @param {ReticlePrimitive} primitive
 * @param {MarkedFrame} frame
 * @param {number} scale
 */
const markInView = (primitive, frame, scale) => {
  const reach =
    primitive.kind === 'line' ? 0 : primitive.radius + (primitive.kind === 'ring' ? primitive.width / 2 : 0);
  /** @type {(readonly [number, number])[]} */
  const points =
    primitive.kind === 'line'
      ? [primitive.from, primitive.to]
      : [
          [primitive.center[0] + reach, primitive.center[1]],
          [primitive.center[0] - reach, primitive.center[1]],
          [primitive.center[0], primitive.center[1] + reach],
          [primitive.center[0], primitive.center[1] - reach],
        ];
  return points.every(([x, y]) => opticApertureDistance(x * scale, y * scale, frame.aperture) < INNER_APERTURE);
};

/**
 * The canvas pixels inside the inner aperture, read back once.
 * @param {WebGLRenderingContext | WebGL2RenderingContext} gl
 * @param {MarkedFrame} frame
 */
const apertureCrop = (gl, frame) => {
  const width = gl.drawingBufferWidth;
  const height = gl.drawingBufferHeight;
  const [centerX, centerY] = frame.center;
  const [radiusX, radiusY] = frame.radius;
  const rx = radiusX * frame.aperture.aspectRatio;
  const x0 = Math.max(0, Math.floor((centerX - rx) * width));
  const y0 = Math.max(0, Math.floor((centerY - radiusY) * height));
  const cropWidth = Math.min(width, Math.ceil((centerX + rx) * width)) - x0;
  const cropHeight = Math.min(height, Math.ceil((centerY + radiusY) * height)) - y0;
  if (cropWidth <= 0 || cropHeight <= 0) {
    throw new Error('The scope aperture must intersect the drawing buffer');
  }
  const pixels = new Uint8Array(cropWidth * cropHeight * 4);
  gl.readPixels(x0, y0, cropWidth, cropHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  /** @type {CropPixel[]} */
  const inside = [];
  for (let y = 0; y < cropHeight; y += 1) {
    for (let x = 0; x < cropWidth; x += 1) {
      const u = (x0 + x + 0.5) / width;
      const v = (y0 + y + 0.5) / height;
      const distance = opticApertureDistance((u - centerX) / radiusX, (v - centerY) / radiusY, frame.aperture);
      if (distance < INNER_APERTURE) {
        inside.push({ u, v, offset: (y * cropWidth + x) * 4 });
      }
    }
  }
  return { pixels, inside, pixelSize: Math.hypot(1 / (width * radiusX), 1 / (height * radiusY)) };
};

/**
 * The flat lens image covers most of the aperture, so its colour is the commonest one.
 * @param {Uint8Array} pixels
 * @param {readonly CropPixel[]} inside
 */
const lensColourOf = (pixels, inside) => {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const { offset } of inside) {
    const key = Array.from(pixels.subarray(offset, offset + 3)).join();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const [commonest = '0,0,0'] = [...counts.entries()].reduce(
    (best, entry) => (entry[1] > best[1] ? entry : best),
    ['', -1],
  );
  return commonest.split(',').map(Number);
};

/**
 * The index of the mark nearest (`x`, `y`) within `reach` reticle units, or -1.
 * @param {readonly ReticlePrimitive[]} primitives
 * @param {number} x
 * @param {number} y
 * @param {number} reach
 */
const nearestMark = (primitives, x, y, reach) => {
  let nearest = -1;
  let nearestDistance = reach;
  for (const [index, primitive] of primitives.entries()) {
    const distance = markDistance(primitive, x, y);
    if (distance <= nearestDistance) {
      nearest = index;
      nearestDistance = distance;
    }
  }
  return nearest;
};

/**
 * @param {WebGLRenderingContext | WebGL2RenderingContext} gl
 * @param {MarkedFrame} frame
 * @returns {ReticleMark[]}
 */
const readMarks = (gl, frame) => {
  const { pixels, inside, pixelSize } = apertureCrop(gl, frame);
  const lens = lensColourOf(pixels, inside);
  const scale = reticleScale(frame.reticle, frame.magnification);
  const [reticleX, reticleY] = frame.reticleCenter;
  const [radiusX, radiusY] = frame.radius;
  const { primitives } = frame.reticle;
  const marks = primitives.map((primitive, index) => ({
    label: markLabel(primitive, index),
    inView: markInView(primitive, frame, scale),
    pixels: 0,
    ink: 0,
    peak: 0,
  }));
  for (const { u, v, offset } of inside) {
    const x = (u - reticleX) / radiusX / scale;
    const y = (v - reticleY) / radiusY / scale;
    const mark = marks[nearestMark(primitives, x, y, (FRINGE_PIXELS * pixelSize) / scale)];
    if (mark) {
      const ink = Math.max(...lens.map((channel, index) => Math.abs((pixels[offset + index] ?? 0) - channel))) / 255;
      mark.pixels += 1;
      mark.ink += ink;
      mark.peak = Math.max(mark.peak, ink);
    }
  }
  return marks;
};

/**
 * The aimed optic's sight picture, held fixed across reads so sway and breathing cannot move a hairline's
 * sub-pixel phase between them.
 * @param {Pick<PrimaryActionTest, 'view'>} test
 * @returns {MarkedFrame}
 */
export const heldSightPicture = ({ view }) => {
  const frame = view.held.opticLensFrame;
  if (!frame?.reticle) {
    throw new Error('The reticle read needs an aimed optic with a reticle');
  }
  return { ...frame, reticle: frame.reticle };
};

/**
 * Draws the next frame with every scene object hidden, so the zoom image is a flat field, and `sight` with its
 * reticle centred on its lens at the canvas centre moved by `offset` display pixels. Then reads each reticle mark
 * from the canvas.
 * @param {Pick<PrimaryActionTest, 'engine'>} test
 * @param {MarkedFrame} sight
 * @param {readonly [number, number]} offset
 * @returns {Promise<ReticleRead>}
 */
export const reticleMarksOverFlatLens = ({ engine }, sight, offset) => {
  const { renderer, scene, mood } = renderedEngine(engine);
  const gl = renderer.getContext();
  const { render } = mood;
  return new Promise((done, fail) => {
    mood.render = (drawHands, opticFrame) => {
      mood.render = render;
      if (!opticFrame) {
        render.call(mood, drawHands, opticFrame);
        fail(new Error('The reticle read needs the optic still aimed'));
        return;
      }
      /** @type {readonly [number, number]} */
      const center = [0.5 + offset[0] / gl.drawingBufferWidth, 0.5 + offset[1] / gl.drawingBufferHeight];
      /** @type {MarkedFrame} */
      const frame = { ...sight, center, reticleCenter: center };
      const { background } = scene;
      const shown = scene.children.map((child) => child.visible);
      scene.background = LENS_IMAGE;
      for (const child of scene.children) {
        child.visible = false;
      }
      try {
        render.call(mood, drawHands, frame);
      } finally {
        scene.background = background;
        for (const [index, child] of scene.children.entries()) {
          child.visible = shown[index] ?? true;
        }
      }
      done({ renderScale: mood.renderScale, marks: readMarks(gl, frame) });
    };
  });
};
