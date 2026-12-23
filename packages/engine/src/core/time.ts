/** Clock- and dimension-branded numeric units used inside the game. JSON is parsed into these once at its boundary. */
declare const timeBrand: unique symbol;

export type SimSeconds = number & { readonly [timeBrand]: 'SimSeconds' };
export type GameSeconds = number & { readonly [timeBrand]: 'GameSeconds' };
export type RealSeconds = number & { readonly [timeBrand]: 'RealSeconds' };
export type SimTimestamp = number & { readonly [timeBrand]: 'SimTimestamp' };
export type GameTimestamp = number & { readonly [timeBrand]: 'GameTimestamp' };
export type RealTimestamp = number & { readonly [timeBrand]: 'RealTimestamp' };
export type SimRate = number & { readonly [timeBrand]: 'SimRate' };
export type GameRate = number & { readonly [timeBrand]: 'GameRate' };
export type SimAcceleration = number & { readonly [timeBrand]: 'SimAcceleration' };
export type GameTimeOfDay = number & { readonly [timeBrand]: 'GameTimeOfDay' };

const finiteNonNegative = (value: number, label: string): number => {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be finite and non-negative`);
  }
  return value;
};

/** Constructors are the only numeric-to-brand boundary for runtime values. */
export const simSeconds = (value: number): SimSeconds => finiteNonNegative(value, 'SimSeconds') as SimSeconds;
export const gameSeconds = (value: number): GameSeconds => finiteNonNegative(value, 'GameSeconds') as GameSeconds;
export const realSeconds = (value: number): RealSeconds => finiteNonNegative(value, 'RealSeconds') as RealSeconds;
export const simTimestamp = (value: number): SimTimestamp => finiteNonNegative(value, 'SimTimestamp') as SimTimestamp;
export const realTimestamp = (value: number): RealTimestamp =>
  finiteNonNegative(value, 'RealTimestamp') as RealTimestamp;
export const simRate = (value: number): SimRate => finiteNonNegative(value, 'SimRate') as SimRate;
export const simAcceleration = (value: number): SimAcceleration =>
  finiteNonNegative(value, 'SimAcceleration') as SimAcceleration;
export const gameTimeOfDay = (value: number): GameTimeOfDay => {
  if (!Number.isFinite(value) || value < 0 || value >= 86_400) {
    throw new RangeError('GameTimeOfDay must be in [0, 86400)');
  }
  return value as GameTimeOfDay;
};

/** Unit-normalizing constructors for numeric content fields. */
export const simMinutes = (value: number): SimSeconds => simSeconds(finiteNonNegative(value, 'SimMinutes') * 60);
export const gameMinutes = (value: number): GameSeconds => gameSeconds(finiteNonNegative(value, 'GameMinutes') * 60);
export const gameHours = (value: number): GameSeconds => gameSeconds(finiteNonNegative(value, 'GameHours') * 3600);
export const gameSecondsToMinutes = (value: GameSeconds): number => value / 60;
export const simPerMinute = (value: number): SimRate => simRate(finiteNonNegative(value, 'SimPerMinute') / 60);
export const gamePerHour = (value: number): GameRate => (finiteNonNegative(value, 'GamePerHour') / 3600) as GameRate;

/** A pace the world ran at before its latest change. */
interface EarlierPace {
  readonly ratio: number;
  readonly untilSimTimestamp: number;
}

export interface ClockConversion {
  /** Game seconds per simulation second, since the last earlier pace ended. */
  readonly ratio: number;
  /** Game seconds at simulation timestamp zero. */
  readonly start: number;
  /** Paces the world has run at before, oldest first; absent in a world whose pace never changed. */
  readonly earlierPaces?: readonly EarlierPace[];
}

/**
 * Game seconds the world has run by a simulation time. At the time a pace ends this is the same float before and after
 * the change, because stamps saved at that time are compared with it exactly.
 */
export const elapsedGameSeconds = (clock: ClockConversion, simTime: number): number => {
  let elapsed = 0;
  let from = 0;
  for (const { ratio, untilSimTimestamp } of clock.earlierPaces ?? []) {
    if (simTime <= untilSimTimestamp) {
      return elapsed + (simTime - from) * ratio;
    }
    elapsed += (untilSimTimestamp - from) * ratio;
    from = untilSimTimestamp;
  }
  return elapsed + (simTime - from) * clock.ratio;
};

/** The simulation time at which the world has run `gameTime` game seconds. */
export const simTimeAtElapsed = (clock: ClockConversion, gameTime: number): number => {
  let elapsed = 0;
  let from = 0;
  for (const { ratio, untilSimTimestamp } of clock.earlierPaces ?? []) {
    const ended = elapsed + (untilSimTimestamp - from) * ratio;
    if (gameTime <= ended) {
      return from + (gameTime - elapsed) / ratio;
    }
    elapsed = ended;
    from = untilSimTimestamp;
  }
  return from + (gameTime - elapsed) / clock.ratio;
};

/**
 * Game seconds in the simulation span that ends at a time. A span begun before a change of pace, such as the tick a
 * save interrupted, counts each part at the pace it ran at.
 */
export const gameSecondsOver = (clock: ClockConversion, span: number, endsAtSimTime: number): GameSeconds => {
  let elapsed = 0;
  let from = endsAtSimTime - span;
  let left = span;
  for (const { ratio, untilSimTimestamp } of clock.earlierPaces ?? []) {
    if (endsAtSimTime <= untilSimTimestamp) {
      return gameSeconds(elapsed + left * ratio);
    }
    if (untilSimTimestamp > from) {
      elapsed += (untilSimTimestamp - from) * ratio;
      from = untilSimTimestamp;
      left = endsAtSimTime - untilSimTimestamp;
    }
  }
  return gameSeconds(elapsed + left * clock.ratio);
};

/** Span conversion at the clock's present pace; a span that already ran takes `gameSecondsOver`. */
export const simToGameSeconds = (clock: ClockConversion, span: SimSeconds): GameSeconds =>
  gameSeconds(span * clock.ratio);
export const gameToSimSeconds = (clock: ClockConversion, span: GameSeconds): SimSeconds =>
  simSeconds(span / clock.ratio);

/** Explicit instant conversion includes the saved clock origin. */
export const simToGameTimestamp = (clock: ClockConversion, instant: SimTimestamp): GameTimestamp =>
  finiteNonNegative(clock.start + elapsedGameSeconds(clock, instant), 'GameTimestamp') as GameTimestamp;
export const gameToSimTimestamp = (clock: ClockConversion, instant: GameTimestamp): SimTimestamp =>
  simTimestamp(simTimeAtElapsed(clock, instant - clock.start));
/** Physics steps in a simulated second. */
export const PHYSICS_RATE = 60;
