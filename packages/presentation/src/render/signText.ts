/** A font's measures, in its own design pixels. */
export interface LetterMetrics {
  /** How far a character moves the pen along its line. */
  readonly advance: (char: string) => number;
  /** How far a character's ink reaches above its baseline, and below it. */
  readonly ascent: (char: string) => number;
  readonly descent: (char: string) => number;
  /** The space between one line's ink and the next. */
  readonly lineGap: number;
}

export interface FittedLine {
  readonly text: string;
  /** In design pixels, as are the line's ink extents. */
  readonly width: number;
  readonly ascent: number;
  readonly descent: number;
}

export interface FittedText {
  readonly lines: readonly FittedLine[];
  /** Face units per design pixel. */
  readonly scale: number;
  /** The lines' whole height, gaps included, in design pixels. */
  readonly height: number;
}

const SPACES = /\s+/u;

const most = (values: readonly number[]): number => values.reduce((top, value) => Math.max(top, value), 0);

const lineOf = (words: readonly string[], metrics: LetterMetrics): FittedLine => {
  const text = words.join(' ');
  const chars = [...text];
  return {
    text,
    width: chars.reduce((width, char) => width + metrics.advance(char), 0),
    ascent: most(chars.map(metrics.ascent)),
    descent: most(chars.map(metrics.descent)),
  };
};

/**
 * For every line count, the words split into that many lines, in order, with the widest line as narrow as it can be:
 * the balanced split a greedy fill misses. `narrowest[k][i]` is the widest line of the best split of the words from
 * `i` on into `k + 1` lines, and `breakAt[k][i]` where its first line ends.
 */
const balancedLines = (words: readonly string[], metrics: LetterMetrics): FittedLine[][] => {
  const n = words.length;
  const space = metrics.advance(' ');
  const starts = [0];
  for (const word of words) {
    starts.push(starts.at(-1)! + [...word].reduce((width, char) => width + metrics.advance(char), 0) + space);
  }
  const span = (from: number, to: number): number => starts[to]! - starts[from]! - space;
  const narrowest = [Array.from({ length: n }, (_, i) => span(i, n))];
  const breakAt = [Array.from({ length: n }, () => n)];
  for (let k = 1; k < n; k++) {
    const widths: number[] = [];
    const breaks: number[] = [];
    for (let i = 0; i < n - k; i++) {
      let best = Number.POSITIVE_INFINITY;
      let end = i + 1;
      for (let j = i + 1; j <= n - k; j++) {
        const widest = Math.max(span(i, j), narrowest[k - 1]![j]!);
        if (widest < best) {
          best = widest;
          end = j;
        }
      }
      widths[i] = best;
      breaks[i] = end;
    }
    narrowest.push(widths);
    breakAt.push(breaks);
  }
  return breakAt.map((_, count) => {
    const lines: FittedLine[] = [];
    let from = 0;
    for (let k = count; k >= 0; k--) {
      const to = breakAt[k]![from]!;
      lines.push(lineOf(words.slice(from, to), metrics));
      from = to;
    }
    return lines;
  });
};

const heightOf = (lines: readonly FittedLine[], metrics: LetterMetrics): number =>
  lines.reduce((height, line) => height + line.ascent + line.descent, 0) + metrics.lineGap * (lines.length - 1);

/**
 * `text` laid out to fill a `width` by `height` face as large as it fits, breaking only between words, so a short
 * title stays one line and a long one wraps rather than shrinking to a sliver. Fewer lines win a tie.
 */
export const fitText = (text: string, width: number, height: number, metrics: LetterMetrics): FittedText => {
  const words = text.trim().split(SPACES);
  let best: FittedText | undefined;
  for (const lines of balancedLines(words, metrics)) {
    const tall = heightOf(lines, metrics);
    const scale = Math.min(width / most(lines.map((line) => line.width)), height / tall);
    if (best === undefined || scale > best.scale) {
      best = { lines, scale, height: tall };
    }
  }
  return best!;
};
