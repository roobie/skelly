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
 * The words split into `count` lines, in order, with the widest line as narrow as it can be. Titles are a few words, so
 * trying every split costs nothing and finds the balanced one a greedy fill misses.
 */
const balancedLines = (words: readonly string[], count: number, metrics: LetterMetrics): FittedLine[] => {
  if (count === 1) {
    return [lineOf(words, metrics)];
  }
  let best: FittedLine[] = [];
  for (let first = 1; first <= words.length - count + 1; first++) {
    const lines = [lineOf(words.slice(0, first), metrics), ...balancedLines(words.slice(first), count - 1, metrics)];
    if (best.length === 0 || most(lines.map(({ width }) => width)) < most(best.map(({ width }) => width))) {
      best = lines;
    }
  }
  return best;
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
  for (let count = 1; count <= words.length; count++) {
    const lines = balancedLines(words, count, metrics);
    const tall = heightOf(lines, metrics);
    const scale = Math.min(width / most(lines.map((line) => line.width)), height / tall);
    if (best === undefined || scale > best.scale) {
      best = { lines, scale, height: tall };
    }
  }
  return best!;
};
