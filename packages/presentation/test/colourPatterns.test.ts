import { PATTERN_SETTINGS } from '@skelly/engine/content';
import { describe, expect, it } from 'vitest';
import { COLOUR_PATTERN_GLSL, colourPatternConfigs, colourPatternUniforms } from '../src/render/colourPatterns.ts';

const names = (pattern: keyof typeof PATTERN_SETTINGS, group: 'colors' | 'values') =>
  PATTERN_SETTINGS[pattern][group] as readonly string[];
const colorsOf = (pattern: keyof typeof PATTERN_SETTINGS, hex: string) =>
  Object.fromEntries(names(pattern, 'colors').map((name) => [name, hex]));

describe('self-colouring pattern settings in the shader', () => {
  it('reads each colour by its declared name, whatever order the block lists them', () => {
    const [first, ...rest] = names('rock', 'colors');
    const forward: Record<string, string> = Object.fromEntries([
      [first!, '#ff0000'],
      ...rest.map((name) => [name, '#00ff00']),
    ]);
    const backward = Object.fromEntries(Object.entries(forward).reverse());
    const read = (patternColors: Record<string, string>) =>
      colourPatternConfigs([{ pattern: 'rock', color: '#808080', patternColors }]).rock.colors;
    expect(read(backward)).toEqual(read(forward));
    expect(read(forward)[0]).toEqual([1, 0, 0]);
  });

  it('takes the settings of the first block that has the pattern, and the block colour as the base to read shading against', () => {
    const configs = colourPatternConfigs([
      { color: '#000000' },
      { pattern: 'heather', color: '#ffffff', patternColors: colorsOf('heather', '#0000ff') },
      { pattern: 'heather', color: '#000000', patternColors: colorsOf('heather', '#ff0000') },
    ]);
    expect(configs.heather.colors[0]).toEqual([0, 0, 1]);
    expect(configs.heather.base).toEqual([1, 1, 1]);
  });

  it('gives every declared colour and value a uniform slot the shader declares', () => {
    const uniforms = colourPatternUniforms(colourPatternConfigs([]));
    for (const [pattern, { colors, values }] of Object.entries(PATTERN_SETTINGS)) {
      const stem = `u${pattern[0]!.toUpperCase()}${pattern.slice(1)}`;
      expect((uniforms[`${stem}Colors`]!.value as Float32Array).length).toBe(colors.length * 3);
      expect(COLOUR_PATTERN_GLSL).toContain(`uniform vec3 ${stem}Colors[${colors.length}];`);
      if (values.length > 0) {
        expect((uniforms[`${stem}Values`]!.value as Float32Array).length).toBe(values.length);
      }
    }
  });

  it('decodes a palette colour only when the chunk is drawn linear, never unconditionally', () => {
    expect(COLOUR_PATTERN_GLSL).toContain('uLinearColors > 0.5 ? srgbToLinear(c) : c');
    for (const pattern of Object.keys(PATTERN_SETTINGS)) {
      expect(COLOUR_PATTERN_GLSL).not.toContain(`srgbToLinear(u${pattern[0]!.toUpperCase()}${pattern.slice(1)}Colors`);
    }
  });
});
