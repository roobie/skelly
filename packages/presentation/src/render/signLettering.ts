import type { ContentFile, Registry, SignFace } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/inventory';
import {
  BufferGeometry,
  CanvasTexture,
  Color,
  Float32BufferAttribute,
  LinearMipmapLinearFilter,
  NearestFilter,
} from 'three';
import { bundledAssetUrl, type PackAssetFiles } from '../presentation/bundledAssets.ts';
import { fitText, type LetterMetrics } from './signText.ts';
import { addSkyAnchors } from './skyAnchor.ts';

type FontDef = NonNullable<ContentFile['fonts']>[number];

/** Where a glyph's ink sits in the atlas, in texture coordinates, and its ink box in design pixels about the pen. */
interface Glyph {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
  /** Where the ink starts and ends along the line, from the pen. */
  readonly inkStart: number;
  readonly inkEnd: number;
  readonly ascent: number;
  readonly descent: number;
  readonly advance: number;
}

const ATLAS_TEXELS = 1024;
/** Texels left clear round each glyph, so a mip level's blur does not reach a neighbour's ink. */
const PAD = 4;
const FAMILY = 'skelly-sign-lettering';
/** How far the lettering stands proud of its face, in blocks, so the two never fight for depth. */
const LIFT = 0.004;
/** A board this light or lighter takes dark ink. */
const LIGHT_BOARD = 0.35;

/**
 * Letters sign faces from one font drawn into one shared atlas as the faces need its glyphs, so any title is lettered
 * at runtime and no sign has a texture of its own (`packages/deadvox/docs/readables.md`, "Sign faces"). A glyph keeps
 * its place once drawn, so a geometry built earlier stays right as the atlas grows.
 */
export class SignLettering {
  readonly texture: CanvasTexture;
  readonly metrics: LetterMetrics;
  private readonly context: CanvasRenderingContext2D;
  private readonly glyphs = new Map<string, Glyph | null>();
  private readonly geometries = new Map<string, BufferGeometry>();
  private readonly rowTexels: number;
  private penX = 0;
  private penY = 0;

  private readonly font: FontDef;

  private constructor(font: FontDef, canvas: HTMLCanvasElement) {
    this.font = font;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
      throw new Error('sign lettering needs a 2D canvas');
    }
    this.context = context;
    context.font = `${font.emPixels * font.rasterScale}px "${FAMILY}"`;
    context.textBaseline = 'alphabetic';
    context.fillStyle = '#ffffff';
    const line = context.measureText('Hg');
    this.rowTexels = Math.ceil(line.fontBoundingBoxAscent + line.fontBoundingBoxDescent) + 2 * PAD;
    this.texture = new CanvasTexture(canvas);
    this.texture.magFilter = NearestFilter;
    this.texture.minFilter = LinearMipmapLinearFilter;
    this.texture.flipY = false;
    this.metrics = {
      advance: (char) => this.glyph(char)?.advance ?? 0,
      ascent: (char) => this.glyph(char)?.ascent ?? 0,
      descent: (char) => this.glyph(char)?.descent ?? 0,
      lineGap: 2,
    };
  }

  /** The stack's sign font, loaded from the product's bundled fonts; none when no font claims the lettering. */
  static async forStack(
    registry: Pick<Registry, 'fonts' | 'contentOrigins'>,
    fonts: PackAssetFiles,
  ): Promise<SignLettering | undefined> {
    const font = claimed(registry.fonts, 'signLettering');
    if (!font) {
      return undefined;
    }
    const url = bundledAssetUrl(fonts, registry.contentOrigins.get(`fonts:${font.id}`)?.source, font.file);
    if (url === undefined) {
      throw new Error(`No bundled font file ${font.file} for font "${font.id}"`);
    }
    return await SignLettering.load(font, url);
  }

  /** Loads the font from `url` and readies an empty atlas for it. */
  static async load(font: FontDef, url: string): Promise<SignLettering> {
    const face = new FontFace(FAMILY, `url("${url}")`);
    await face.load();
    document.fonts.add(face);
    const canvas = document.createElement('canvas');
    canvas.width = ATLAS_TEXELS;
    canvas.height = ATLAS_TEXELS;
    return new SignLettering(font, canvas);
  }

  /** The ink a board of `color` is lettered in. */
  inkFor(color: string): string {
    const { r, g, b } = new Color(color);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b >= LIGHT_BOARD ? this.font.ink.dark : this.font.ink.light;
  }

  /**
   * One quad per glyph of `face`'s title, in the coordinates a shaped piece of `size` is drawn in: x and z centred,
   * y from its base. Cached under `key`, which names the face's definition.
   */
  geometry(key: string, face: SignFace, size: readonly [number, number, number]): BufferGeometry {
    const kept = this.geometries.get(key);
    if (kept) {
      return kept;
    }
    const margin = this.font.marginBlocks;
    const fitted = fitText(face.text, face.width - 2 * margin, face.height - 2 * margin, this.metrics);
    const { scale } = fitted;
    const positions: number[] = [];
    const uvs: number[] = [];
    const z = face.z - size[2] / 2 - LIFT;
    // The face looks along -z, so a reader in front of it reads towards -x.
    const centreX = face.x + face.width / 2 - size[0] / 2;
    let top = face.y + face.height / 2 + (fitted.height * scale) / 2;
    for (const line of fitted.lines) {
      const baseline = top - line.ascent * scale;
      let pen = centreX + (line.width * scale) / 2;
      for (const char of line.text) {
        const glyph = this.glyph(char);
        if (glyph && glyph.inkEnd > glyph.inkStart) {
          const near = pen - glyph.inkStart * scale;
          const far = pen - glyph.inkEnd * scale;
          const low = baseline - glyph.descent * scale;
          const high = baseline + glyph.ascent * scale;
          positions.push(near, low, z, far, low, z, far, high, z, near, low, z, far, high, z, near, high, z);
          const { u0, u1, v0, v1 } = glyph;
          uvs.push(u0, v1, u1, v1, u1, v0, u0, v1, u1, v0, u0, v0);
        }
        pen -= (glyph?.advance ?? 0) * scale;
      }
      top = baseline - line.descent * scale - this.metrics.lineGap * scale;
    }
    this.texture.needsUpdate = true;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute(
      'normal',
      new Float32BufferAttribute(
        positions.map((_, at) => (at % 3 === 2 ? -1 : 0)),
        3,
      ),
    );
    geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
    addSkyAnchors(geometry, size);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    this.geometries.set(key, geometry);
    return geometry;
  }

  dispose(): void {
    for (const geometry of this.geometries.values()) {
      geometry.dispose();
    }
    this.geometries.clear();
    this.texture.dispose();
  }

  /** `char`'s glyph, drawn into the atlas the first time it is asked for; null once the atlas is full. */
  private glyph(char: string): Glyph | undefined {
    if (this.glyphs.has(char)) {
      return this.glyphs.get(char) ?? undefined;
    }
    const k = this.font.rasterScale;
    const measure = this.context.measureText(char);
    const left = Math.ceil(measure.actualBoundingBoxLeft);
    const right = Math.ceil(measure.actualBoundingBoxRight);
    const ascent = Math.ceil(measure.actualBoundingBoxAscent);
    const descent = Math.ceil(measure.actualBoundingBoxDescent);
    const width = Math.max(0, left + right);
    if (this.penX + width + 2 * PAD > ATLAS_TEXELS) {
      this.penX = 0;
      this.penY += this.rowTexels;
    }
    if (this.penY + this.rowTexels > ATLAS_TEXELS) {
      this.glyphs.set(char, null);
      return undefined;
    }
    const x = this.penX + PAD;
    const y = this.penY + PAD;
    this.context.fillText(char, x + left, y + ascent);
    if (width > 0 && ascent + descent > 0) {
      // A pixel font's ink is whole or none; the canvas's antialiased edge would only blur it.
      const ink = this.context.getImageData(x, y, width, ascent + descent);
      for (let at = 0; at < ink.data.length; at += 4) {
        const solid = ink.data[at + 3]! >= 128 ? 255 : 0;
        ink.data.fill(255, at, at + 3);
        ink.data[at + 3] = solid;
      }
      this.context.putImageData(ink, x, y);
    }
    this.penX += width + 2 * PAD;
    const glyph: Glyph = {
      u0: x / ATLAS_TEXELS,
      v0: y / ATLAS_TEXELS,
      u1: (x + width) / ATLAS_TEXELS,
      v1: (y + ascent + descent) / ATLAS_TEXELS,
      inkStart: -left / k,
      inkEnd: right / k,
      ascent: ascent / k,
      descent: descent / k,
      advance: measure.width / k,
    };
    this.glyphs.set(char, glyph);
    return glyph;
  }
}
