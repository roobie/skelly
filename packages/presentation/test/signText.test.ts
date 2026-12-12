import { describe, expect, it } from 'vitest';
import { fitText, type LetterMetrics } from '../src/render/signText.ts';

/** Every character one unit wide and one tall, so widths are character counts. */
const mono: LetterMetrics = { advance: () => 1, ascent: () => 1, descent: () => 0, lineGap: 0 };

describe('sign face fit', () => {
  it('keeps a title on one line when one line letters it largest', () => {
    const fitted = fitText('two words', 20, 2, mono);
    expect(fitted.lines.map(({ text }) => text)).toEqual(['two words']);
  });

  it('wraps between words, never inside one, when the face is tall for the title', () => {
    const title = 'a much longer title here';
    const fitted = fitText(title, 6, 4, mono);
    expect(fitted.lines.length).toBeGreaterThan(1);
    expect(fitted.lines.map(({ text }) => text).join(' ')).toBe(title);
  });

  it('balances wrapped lines instead of filling the first', () => {
    // Greedy filling to the widest word would leave "aaaa bb" over "cc"; balanced lines are narrower at the top.
    const fitted = fitText('aaaa bb cc', 7, 2, mono);
    const widths = fitted.lines.map(({ width }) => width);
    expect(widths).toHaveLength(2);
    expect(Math.max(...widths)).toBeLessThan('aaaa bb'.length);
  });

  it('measures a long title a bounded number of times, not once per possible split', () => {
    const title = 'one two three four five six seven eight nine ten eleven twelve';
    const words = title.split(' ').length;
    let measured = 0;
    const advance = () => {
      measured += 1;
      return 1;
    };
    fitText(title, 40, 10, { ...mono, advance });
    // Each line count measures the title once, plus the words once up front; trying every split grows exponentially.
    expect(measured).toBeLessThanOrEqual(2 * words * title.length);
  });

  it('fits the lettering inside the face', () => {
    for (const [width, height] of [
      [10, 1],
      [3, 8],
      [5, 5],
    ] as const) {
      const fitted = fitText('one two three four', width, height, mono);
      const widest = Math.max(...fitted.lines.map((line) => line.width));
      expect(widest * fitted.scale).toBeLessThanOrEqual(width + 1e-9);
      expect(fitted.height * fitted.scale).toBeLessThanOrEqual(height + 1e-9);
    }
  });
});
