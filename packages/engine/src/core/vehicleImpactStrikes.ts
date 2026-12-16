import { compareCodeUnits } from './codeUnitOrder.ts';
import type { Vec3 } from './coords.ts';
import { CLOSING_REST_SPEED, IMPACT_BOUNDS } from './vehicleImpactBounds.ts';

/**
 * What one physics step observed of one pair of a build and a participant, read over every collider of the build. The
 * solver's callbacks never reach this: the observer reads manifolds and distances after the step, so a pair moving from
 * one collider of the build to another is one pair.
 */
export interface PairObservation {
  readonly buildId: number;
  readonly participantId: string;
  /** Whether the build's colliders applied a positive impulse to the participant on this step. */
  readonly touching: boolean;
  /** The gap between them in metres: 0 while touching, infinite beyond the observer's reach. */
  readonly gapMetres: number;
  /** The impulse the build's colliders alone applied along the contact normal on this step, in newton seconds. */
  readonly contactImpulse: number;
  /** Unit, from the build to the participant, impulse weighted; zero while no impulse was applied. */
  readonly normal: Readonly<Vec3>;
  /** The impulse-weighted contact point in world metres. */
  readonly point: Readonly<Vec3>;
  /** The fitting and part whose collider applied the most impulse; empty while none did. */
  readonly fittingId: string;
  readonly partId: string;
  /** How fast the pair still approaches along the normal after the solve, before the shove's reset, in metres a second. */
  readonly closingSpeed: number;
  /** How fast the pair approached along the normal as the step began, in metres a second. */
  readonly approachSpeed: number;
  /** How much the build's velocity along the normal changed on this step, in metres a second; negative when it slowed. */
  readonly buildSpeedChange: number;
  /** The build's speed towards the participant after the step, in metres a second. */
  readonly buildSpeedAlong: number;
}

/** A strike's measurement once its window has closed. */
export interface StrikeCommit {
  readonly episode: number;
  readonly buildId: number;
  readonly participantId: string;
  readonly fittingId: string;
  readonly partId: string;
  readonly point: Readonly<Vec3>;
  readonly normal: Readonly<Vec3>;
  /** The sum along the normal of the impulses the build's colliders applied while the window was open. */
  readonly contactImpulse: number;
  /** The contact impulse over the participant's mass: the speed change a free body would have taken. */
  readonly exchangeSpeed: number;
  /** How fast the pair closed on the step the window opened. */
  readonly closingSpeed: number;
  readonly openedStep: number;
  readonly committedStep: number;
}

interface Window {
  impulse: number;
  steps: number;
  strongest: number;
  fittingId: string;
  partId: string;
  point: Vec3;
  normal: Vec3;
  closingSpeed: number;
  openedStep: number;
}

interface Episode {
  readonly id: number;
  readonly buildId: number;
  readonly participantId: string;
  window: Window | undefined;
}

/** An episode's saved form: plain data, keyed by gameplay identities and never by solver handles. */
export interface EpisodesState {
  readonly nextEpisode: number;
  readonly episodes: readonly {
    readonly id: number;
    readonly buildId: number;
    readonly participantId: string;
    readonly window: Window | null;
  }[];
}

/** One observed pair on one step, with the episode it belongs to and what its window did. */
export interface EpisodeStep {
  readonly observation: PairObservation;
  readonly episode: number;
  readonly commit: StrikeCommit | undefined;
  /** Whether a strike window stays open on the pair after this step. */
  readonly windowOpen: boolean;
}

/** Pairs in the order records and simultaneous consequences use: build, participant, then part, never callback order. */
const byIdentity = (a: PairObservation, b: PairObservation): number =>
  a.buildId - b.buildId || compareCodeUnits(a.participantId, b.participantId) || compareCodeUnits(a.partId, b.partId);

const copyWindow = (window: Window): Window => ({ ...window, point: [...window.point], normal: [...window.normal] });

/**
 * The episodes between builds and participants and the strike window each opens. A pair enters an episode at its first
 * contact and leaves it only when the gap exceeds the release distance, so a strike is measured once per episode,
 * whatever the step boundaries or collider seams; a window closes when the pair stops closing or at a fixed length, and
 * what the pair does after never adds to it.
 */
export class ImpactEpisodes {
  private readonly releaseDistanceMetres: number;
  private nextEpisode: number;
  private readonly open = new Map<string, Episode>();

  /** Set while a step wanted an episode beyond the bound; the caller takes the joint fallback and clears it. */
  exhausted = false;

  constructor(releaseDistanceMetres: number, state?: EpisodesState) {
    this.releaseDistanceMetres = releaseDistanceMetres;
    this.nextEpisode = state?.nextEpisode ?? 0;
    for (const { id, buildId, participantId, window } of state?.episodes ?? []) {
      this.open.set(keyOf(buildId, participantId), {
        id,
        buildId,
        participantId,
        window: window ? copyWindow(window) : undefined,
      });
    }
  }

  state(): EpisodesState {
    return {
      nextEpisode: this.nextEpisode,
      episodes: [...this.open.values()]
        .sort((a, b) => a.id - b.id)
        .map(({ id, buildId, participantId, window }) => ({
          id,
          buildId,
          participantId,
          window: window ? copyWindow(window) : null,
        })),
    };
  }

  /** The episodes with a strike window open on `participantId`, across every build, in identity order. */
  openWindows(participantId: string): number[] {
    return [...this.open.values()]
      .filter((episode) => episode.participantId === participantId && episode.window)
      .map(({ id }) => id)
      .sort((a, b) => a - b);
  }

  /**
   * Closes every strike window open on `participantId` because a step was refused, committing what its accepted steps
   * measured; the episodes stay open until their pairs are released.
   */
  closeWindows(step: number, participantId: string, massOf: (participantId: string) => number): StrikeCommit[] {
    const commits: StrikeCommit[] = [];
    for (const episode of [...this.open.values()].sort((a, b) => a.buildId - b.buildId)) {
      if (episode.participantId === participantId) {
        const commit = this.commit(episode, step, massOf);
        if (commit) {
          commits.push(commit);
        }
      }
    }
    return commits;
  }

  /** The episode id of a pair, if it is in one. */
  episodeOf(buildId: number, participantId: string): number | undefined {
    return this.open.get(keyOf(buildId, participantId))?.id;
  }

  get count(): number {
    return this.open.size;
  }

  /**
   * Takes the step's observations and returns what each did. `massOf` gives a participant's content mass, which turns
   * a contact impulse into an exchange speed. Unfinished windows commit when their pair leaves.
   */
  observe(
    step: number,
    observations: readonly PairObservation[],
    massOf: (participantId: string) => number,
  ): EpisodeStep[] {
    const ordered = [...observations].sort(byIdentity);
    const steps: EpisodeStep[] = [];
    for (const observation of ordered) {
      const key = keyOf(observation.buildId, observation.participantId);
      const known = this.open.get(key);
      const episode = known ?? this.enter(key, observation, step);
      if (!episode) {
        continue;
      }
      if (known && !observation.touching && observation.gapMetres > this.releaseDistanceMetres) {
        const commit = this.commit(episode, step, massOf);
        this.open.delete(key);
        steps.push({ observation, episode: episode.id, commit, windowOpen: false });
        continue;
      }
      const commit = this.advance(episode, observation, step, massOf);
      steps.push({ observation, episode: episode.id, commit, windowOpen: episode.window !== undefined });
    }
    return steps;
  }

  /** A new episode for a pair's first contact, or none while the pair is apart or the bound is spent. */
  private enter(key: string, observation: PairObservation, step: number): Episode | undefined {
    if (!observation.touching) {
      return undefined;
    }
    if (this.open.size >= IMPACT_BOUNDS.episodes) {
      this.exhausted = true;
      return undefined;
    }
    const id = this.nextEpisode;
    this.nextEpisode += 1;
    const episode: Episode = {
      id,
      buildId: observation.buildId,
      participantId: observation.participantId,
      window: {
        impulse: 0,
        steps: 0,
        strongest: 0,
        fittingId: observation.fittingId,
        partId: observation.partId,
        point: [...observation.point],
        normal: [...observation.normal],
        closingSpeed: observation.approachSpeed,
        openedStep: step,
      },
    };
    this.open.set(key, episode);
    return episode;
  }

  /** Adds the step to the episode's open window, and commits it once the pair stops closing or the window is full. */
  private advance(
    episode: Episode,
    observation: PairObservation,
    step: number,
    massOf: (participantId: string) => number,
  ): StrikeCommit | undefined {
    const { window } = episode;
    if (!window) {
      return undefined;
    }
    if (observation.touching) {
      window.impulse += observation.contactImpulse;
      window.steps += 1;
      if (observation.contactImpulse > window.strongest) {
        window.strongest = observation.contactImpulse;
        window.fittingId = observation.fittingId;
        window.partId = observation.partId;
        window.point = [...observation.point];
        window.normal = [...observation.normal];
      }
    }
    const closing = observation.touching && observation.closingSpeed > CLOSING_REST_SPEED;
    const closes = !closing || window.steps >= IMPACT_BOUNDS.windowSteps;
    return closes ? this.commit(episode, step, massOf) : undefined;
  }

  /** Ends every episode of a participant that died or left, committing its unfinished windows. */
  release(step: number, participantId: string, massOf: (participantId: string) => number): StrikeCommit[] {
    const commits: StrikeCommit[] = [];
    for (const [key, episode] of [...this.open].sort(([, a], [, b]) => a.buildId - b.buildId)) {
      if (episode.participantId === participantId) {
        const commit = this.commit(episode, step, massOf);
        if (commit) {
          commits.push(commit);
        }
        this.open.delete(key);
      }
    }
    return commits;
  }

  private commit(episode: Episode, step: number, massOf: (participantId: string) => number): StrikeCommit | undefined {
    const { window } = episode;
    if (!window) {
      return undefined;
    }
    episode.window = undefined;
    return {
      episode: episode.id,
      buildId: episode.buildId,
      participantId: episode.participantId,
      fittingId: window.fittingId,
      partId: window.partId,
      point: window.point,
      normal: window.normal,
      contactImpulse: window.impulse,
      exchangeSpeed: window.impulse / massOf(episode.participantId),
      closingSpeed: window.closingSpeed,
      openedStep: window.openedStep,
      committedStep: step,
    };
  }
}

const keyOf = (buildId: number, participantId: string): string => `${buildId}\u0000${participantId}`;
