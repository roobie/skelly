/**
 * The engine's counts for the vehicle world's participants, each a bound on work or on retained state, so exhaustion
 * has one deterministic outcome (the joint fallback) rather than an unbounded step. They are engine constants, not
 * content: a mod cannot make the solve more expensive than the engine has measured it to be.
 */
export const IMPACT_BOUNDS = {
  /** Participants admitted to one vehicle world at a time, the dynamic proxies of its solve. */
  participants: 48,
  /** Colliders one build may bring to the solve, its hull pieces, running gear and moving fittings together. */
  buildColliders: 1024,
  /** Fixed proxies an engine obstruction may add to one solve: the cells that blocked a participant's path. */
  obstructionCells: 64,
  /** Contact pairs read on one step across every participant. */
  contactPairs: 4096,
  /** Episodes retained at once, open or waiting for their pair to be released. */
  episodes: 256,
  /** Times a chain whose accepted paths were not all legal is solved again before the joint fallback takes it. */
  chainSolves: 3,
  /** Steps a strike window stays open when the pair never stops closing, which ends it at a fixed length. */
  windowSteps: 6,
  /** Steps from a decision period's opening to its deadline, which decides it whatever windows are still open. */
  anchorPeriodSteps: 12,
  /** Steps after its first row that a record of waiting compression still takes new rows. */
  pressureRecordSteps: 12,
} as const;

/** A pair closing slower than this, in metres a second, no longer closes: the contact has done its exchange. */
export const CLOSING_REST_SPEED = 0.2;

/** A build slower than this along a pair's normal, in metres a second, is stopped against it. */
export const STOPPED_SPEED = 0.1;

/** Impulse below this, in newton seconds, is solver noise rather than contact. */
export const NOISE_IMPULSE = 1e-6;

/**
 * The farthest, in blocks, a solve may sink a body into what holds it before the engine treats its pose as out of
 * place: under a crush the solver's contacts give by more than the engine's hard ground ever does.
 */
export const SOLVER_PENETRATION_BLOCKS = 0.1;
