// The surface patterns that colour a block themselves, as camo does, instead of scaling its colour by one brightness
// factor (`surfacePatterns.ts`, `patternShade`): natural rock, the loose stone beside it and heather. Their colours and
// amounts are block content (`PATTERN_SETTINGS`); the shapes are drawn here. Spliced into the chunk fragment shader
// after the shared noise helpers of `SURFACE_PATTERN_GLSL`, and every feature fades out as the pixel footprint
// outgrows it, so distance keeps tone and loses detail instead of shimmering.

import { PATTERN_SETTINGS } from '@skelly/engine/content';

type Rgb = [number, number, number];
type PatternName = keyof typeof PATTERN_SETTINGS;

export interface ColourPatternConfig {
  readonly colors: readonly Rgb[];
  readonly values: readonly number[];
  /** The block colour its vertex colour is measured against, so corner shading can be read back out of it. */
  readonly base: Rgb;
}

const PATTERNS = Object.keys(PATTERN_SETTINGS) as PatternName[];
const rgb = (hex: string): Rgb =>
  [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset + 1, offset + 3), 16) / 255) as Rgb;
const uniformStem = (pattern: PatternName): string => `u${pattern[0]!.toUpperCase()}${pattern.slice(1)}`;
/** The shader expression for one named colour of a pattern, in the colour space the chunk is drawn in. */
const colour = (pattern: PatternName, name: string): string => {
  const index = (PATTERN_SETTINGS[pattern].colors as readonly string[]).indexOf(name);
  if (index < 0) {
    throw new Error(`pattern "${pattern}" declares no colour "${name}"`);
  }
  return `paletteColour(${uniformStem(pattern)}Colors[${index}])`;
};

/** Each colour pattern's values from the merged registry: its first block's, as one set serves the pattern. */
export const colourPatternConfigs = (
  blocks: readonly {
    pattern?: string | undefined;
    color: string;
    patternColors?: Readonly<Record<string, string>> | undefined;
    patternValues?: Readonly<Record<string, number>> | undefined;
  }[],
): Record<PatternName, ColourPatternConfig> => {
  const configs = {} as Record<PatternName, ColourPatternConfig>;
  for (const pattern of PATTERNS) {
    const block = blocks.find((candidate) => candidate.pattern === pattern);
    const { colors, values } = PATTERN_SETTINGS[pattern];
    configs[pattern] = {
      colors: colors.map((name) => rgb(block?.patternColors?.[name] ?? '#000000')),
      values: values.map((name) => block?.patternValues?.[name] ?? 0),
      base: rgb(block?.color ?? '#ffffff'),
    };
  }
  return configs;
};

/** The shader uniforms that carry `colourPatternConfigs`' sets, named as `COLOUR_PATTERN_GLSL` declares them. */
export const colourPatternUniforms = (
  configs: Record<PatternName, ColourPatternConfig>,
): Record<string, { value: unknown }> =>
  Object.fromEntries(
    PATTERNS.flatMap((pattern) => {
      const stem = uniformStem(pattern);
      const { colors, values, base } = configs[pattern];
      return [
        [`${stem}Colors`, { value: new Float32Array(colors.flat()) }],
        ...(values.length > 0 ? [[`${stem}Values`, { value: new Float32Array(values) }]] : []),
        [`${stem}Base`, { value: new Float32Array(base) }],
      ];
    }),
  );

const DECLARATIONS = PATTERNS.map((pattern) => {
  const stem = uniformStem(pattern);
  const { colors, values } = PATTERN_SETTINGS[pattern];
  return [
    `uniform vec3 ${stem}Colors[${colors.length}];`,
    values.length > 0 ? `uniform float ${stem}Values[${values.length}];` : '',
    `uniform vec3 ${stem}Base;`,
  ].join('\n');
}).join('\n');

export const COLOUR_PATTERN_GLSL = `
${DECLARATIONS}
uniform float uLinearColors;

// Block colours are authored as sRGB. The default look draws them as they are, so the palettes follow whichever space
// the vertex colours are in; decoding them always would darken these patterns beside every other block.
vec3 paletteColour(vec3 c) {
  return uLinearColors > 0.5 ? srgbToLinear(c) : c;
}

// A feature of the given size (metres) is fully drawn until a pixel nears a fifth of it, and gone by three fifths.
float rangeFade(float fw, float size) {
  return 1.0 - clamp((fw / size - 0.2) / 0.4, 0.0, 1.0);
}

// Value noise summed over rotated octaves, so the lattice does not show as axis-aligned blobs. About 0.5 on average.
float fbm(vec2 p, int octaves) {
  float sum = 0.0;
  float amp = 0.5;
  float total = 0.0;
  const mat2 turn = mat2(0.8253356, 0.5646425, -0.5646425, 0.8253356);
  for (int o = 0; o < 4; o++) {
    if (o >= octaves) break;
    sum += amp * vnoise(p + vec2(float(o) * 17.3, -float(o) * 9.1));
    total += amp;
    p = turn * p * 2.03;
    amp *= 0.5;
  }
  return sum / total;
}

// Small, soft, fringed rosettes of lichen gathered in drifts, faint at range: hard blobs read as paint splats.
vec3 softLichen(vec3 col, vec2 uv, float fw, float exposure, float amount) {
  float drift = fbm(uv / 2.0 + vec2(-7.0, 0.0), 2);
  float rosette = fbm(uv / 0.05 + vec2(31.0, 0.0), 3);
  float near = rangeFade(fw, 0.05);
  float cover = clamp((rosette + 0.6 * drift - 0.98) / 0.10, 0.0, 1.0) * near;
  cover *= 0.6 + 0.4 * fbm(uv / 0.012, 1) * rangeFade(fw, 0.012);
  cover = (cover + 0.05 * clamp(drift - 0.4, 0.0, 1.0) * (1.0 - near)) * exposure;
  bool warm = fbm(uv / 3.0 + vec2(50.0, 0.0), 2) > 0.6;
  vec3 lichen = warm ? ${colour('rock', 'lichen_warm')} : ${colour('rock', 'lichen')};
  return mix(col, lichen, amount * cover);
}

// Rock in two noise levels: big strokes set masses of widely varying size, about half of them split into pieces and a
// few of those again; a fine layer works only in a narrow band along those joints, ragging, chipping and wearing them.
vec3 rockColor(vec2 uv, float fwRaw, float worldY, float side, float ao) {
  float fw = safeFootprint(fwRaw);
  vec2 warped = uv + (vec2(fbm(uv / 2.2, 3), fbm(uv / 2.2 + vec2(13.0, -5.0), 3)) - 0.5) * 1.4;
  vec3 big = voronoi(warped / 1.8);
  vec3 sub = voronoi(warped / 0.6 + vec2(5.3, -2.1));
  vec3 tiny = voronoi(warped / 0.25 + vec2(-7.7, 3.9));
  float eBig = (big.y - big.x) * 1.8 * 0.5;
  float eSub = (sub.y - sub.x) * 0.6 * 0.5;
  float eTiny = (tiny.y - tiny.x) * 0.25 * 0.5;
  bool split = big.z > 0.45;
  bool shatter = split && sub.z > 0.8;
  float edge = split ? min(eBig, eSub) : eBig;
  float piece = split ? sub.z : big.z;
  if (shatter) {
    edge = min(edge, eTiny);
    piece = tiny.z;
  }
  bool onBig = eBig <= edge + 1e-6;
  float band = 1.0 - clamp(edge / 0.12, 0.0, 1.0);
  float fine = 0.5 + (fbm(uv / 0.06 + vec2(3.0, 0.0), 2) - 0.5) * rangeFade(fw, 0.06);
  float fine2 = 0.5 + (fbm(uv / 0.035 + vec2(-9.0, 0.0), 2) - 0.5) * rangeFade(fw, 0.035);
  float e = edge + (fine - 0.5) * 0.07 * band;
  float width = onBig ? 0.006 + 0.026 * vnoise(warped / 0.5) : 0.003 + 0.007 * fine2;
  bool tight = !onBig && vnoise(warped / 0.9 + vec2(4.0, 0.0)) < 0.4;
  float joint = lineMask(e, width, fw) * (tight ? 0.0 : 1.0) * (onBig ? rangeFade(fw, 0.3) : rangeFade(fw, 0.12));
  float jointDark = onBig ? 0.62 : 0.8;
  float chip = band * clamp((fine2 - 0.6) / 0.06, 0.0, 1.0);
  float lip = band * clamp((0.38 - fine) / 0.06, 0.0, 1.0);
  float edgeFade = rangeFade(fw, 0.15);
  float broad = fbm(uv / 7.0 + vec2(3.1, -1.7), 3);
  vec3 base = mix(${colour('rock', 'cool')}, ${colour('rock', 'warm')}, clamp((broad - 0.35) * 2.2, 0.0, 1.0));
  float tone = 0.84 + 0.30 * broad + (big.z - 0.5) * 0.16 + (split ? (piece - 0.5) * 0.08 : 0.0);
  tone += (fbm(uv * 5.0, 2) - 0.5) * 0.10 * rangeFade(fw * 5.0, 1.0);
  float stain = clamp((fbm(vec2(uv.x / 0.8 + 70.0, uv.y / 2.0), 3) - 0.55) / 0.15, 0.0, 1.0);
  tone -= 0.12 * stain;
  tone *= 0.93 + 0.07 * clamp(e / 0.05, 0.0, 1.0) * edgeFade + 0.07 * (1.0 - edgeFade);
  tone += (0.10 * chip - 0.08 * lip) * edgeFade;
  tone += (jointDark - tone) * joint * uRockValues[1];
  // Bedding on faces: bands of world height with a little dip, faint.
  float yb = worldY + (fbm(uv / 9.0, 2) - 0.5) * 0.6;
  float bedding = floor(yb / 0.37);
  tone += side * (hash21(vec2(bedding, bedding * 0.37)) - 0.5) * 0.10;
  vec3 col = base * tone;
  float exposure = mix(1.0, 0.35, side) * ao * (1.0 - band);
  col = softLichen(col, uv, fw, exposure, uRockValues[0]);
  float mossy = clamp((0.8 - ao) / 0.25, 0.0, 1.0) * 0.5;
  return mix(col, ${colour('rock', 'moss')}, mossy);
}

// Loose stones of mixed size in the rock's own tones: a gravelly speckle with a few larger stones scattered apart.
// No cell borders, which read as cobbles.
vec3 screeColor(vec2 uv, float fwRaw) {
  float fw = safeFootprint(fwRaw);
  float grit = fbm(uv / 0.045 + vec2(2.0, 0.0), 2);
  float near = rangeFade(fw, 0.05);
  vec3 cell = voronoi(uv / 0.22 + vec2(7.0, 0.0));
  bool stone = cell.x < 0.28 && cell.z > 0.7;
  float broad = fbm(uv / 3.0 + vec2(1.0, 0.0), 2);
  vec3 base = mix(${colour('scree', 'cool')}, ${colour('scree', 'warm')}, broad);
  float tone = (0.72 + 0.4 * grit) * near + 0.86 * (1.0 - near);
  if (stone) tone = (1.02 + (cell.z - 0.85) * 0.5) * near + tone * (1.0 - near);
  return base * tone * 0.92;
}

// Heather: soft clumps of 20 to 40 cm with dark hollows, olive-brown stems with purple bloom as a speckle over part of
// it. Soft noise, not cells, which would read as cobbles; the twiggy speckle fades at range.
vec3 heatherColor(vec2 uv, float fwRaw) {
  float fw = safeFootprint(fwRaw);
  float clump = fbm(uv / 0.35 + vec2(1.3, 0.0), 3);
  float clumpFade = rangeFade(fw, 0.2);
  float hollow = clamp((0.42 - clump) / 0.12, 0.0, 1.0);
  float twig = fbm(uv / 0.03, 2);
  float twigFade = rangeFade(fw, 0.04);
  float bloomArea = clamp((fbm(uv / 2.5 + vec2(7.0, 0.0), 3) - 0.45) / 0.2, 0.0, 1.0);
  float bloom = bloomArea * (clamp((twig - 0.45) / 0.1, 0.0, 1.0) * twigFade + 0.55 * (1.0 - twigFade));
  float green = clamp((fbm(uv / 4.0 + vec2(-3.0, 9.0), 2) - 0.55) / 0.2, 0.0, 1.0);
  vec3 col = mix(${colour('heather', 'stem')}, ${colour('heather', 'green')}, green);
  col = mix(col, ${colour('heather', 'bloom')}, bloom * uHeatherValues[0]);
  float shade = 0.85 + 0.3 * clump + (twig - 0.5) * 0.35 * twigFade;
  col *= mix(1.0, shade, clumpFade);
  return mix(col, ${colour('heather', 'gap')}, hollow * 0.6 * clumpFade);
}

// The colour of a self-colouring pattern, or a negative red where the pattern is not one. The vertex colour carries
// the mesher's corner shading, which \`ao\` reads back as the sum of its channels against that of the pattern's block colour.
vec3 colourPatternColor(float pat, vec2 uv, float fw, float worldY, float side, vec3 vertexColor, bool linearColors) {
  vec3 base = vec3(-1.0);
  if (pat == PAT_ROCK) {
    base = uRockBase;
  } else if (pat == PAT_SCREE) {
    base = uScreeBase;
  } else if (pat == PAT_HEATHER) {
    base = uHeatherBase;
  } else {
    return base;
  }
  if (linearColors) base = srgbToLinear(base);
  float ao = clamp((vertexColor.r + vertexColor.g + vertexColor.b) / max(base.r + base.g + base.b, 1e-4), 0.0, 1.0);
  vec3 col;
  if (pat == PAT_ROCK) {
    col = rockColor(uv, fw, worldY, side, ao);
  } else if (pat == PAT_SCREE) {
    col = screeColor(uv, fw);
  } else {
    col = heatherColor(uv, fw);
  }
  return col * ao;
}
`;
