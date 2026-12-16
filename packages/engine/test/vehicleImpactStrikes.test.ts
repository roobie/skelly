import { describe, expect, it } from 'vitest';
import { IMPACT_BOUNDS } from '../src/core/vehicleImpactBounds.ts';
import { ImpactEpisodes, type PairObservation, type StrikeCommit } from '../src/core/vehicleImpactStrikes.ts';

const MASS = 80;
const massOf = () => MASS;
const RELEASE = 0.05;

const pair = (over: Partial<PairObservation> = {}): PairObservation => ({
  buildId: 1,
  participantId: 'a',
  touching: true,
  gapMetres: 0,
  contactImpulse: 100,
  normal: [0, 0, 1],
  point: [0, 1, 0],
  fittingId: 'hull',
  partId: 'bumper',
  closingSpeed: 5,
  approachSpeed: 5,
  buildSpeedChange: -1,
  buildSpeedAlong: 4,
  ...over,
});
const APART = pair({ touching: false, gapMetres: 1, contactImpulse: 0, closingSpeed: 0 });
const RESTING = pair({ closingSpeed: 0, contactImpulse: 0 });

describe('ImpactEpisodes', () => {
  it('measures one strike per episode however many steps the pair stays in touch', () => {
    const episodes = new ImpactEpisodes(RELEASE);
    const commits: StrikeCommit[] = [];
    for (let step = 0; step < 40; step += 1) {
      const closing = step < 2;
      for (const { commit } of episodes.observe(step, [closing ? pair() : RESTING], massOf)) {
        if (commit) {
          commits.push(commit);
        }
      }
    }
    expect(commits).toHaveLength(1);
    expect(commits[0]!.contactImpulse).toBe(200);
    expect(commits[0]!.exchangeSpeed).toBe(200 / MASS);
  });

  it('closes a window at its fixed length, so a prolonged push adds nothing past it', () => {
    const episodes = new ImpactEpisodes(RELEASE);
    const commits: StrikeCommit[] = [];
    for (let step = 0; step < IMPACT_BOUNDS.windowSteps * 3; step += 1) {
      commits.push(...episodes.observe(step, [pair()], massOf).flatMap(({ commit }) => (commit ? [commit] : [])));
    }
    expect(commits).toHaveLength(1);
    expect(commits[0]!.contactImpulse).toBe(100 * IMPACT_BOUNDS.windowSteps);
  });

  it('keeps an episode through a gap inside the release distance and ends it beyond', () => {
    const episodes = new ImpactEpisodes(RELEASE);
    episodes.observe(0, [pair()], massOf);
    const first = episodes.episodeOf(1, 'a');
    episodes.observe(1, [{ ...APART, gapMetres: RELEASE / 2 }], massOf);
    expect(episodes.episodeOf(1, 'a')).toBe(first);
    episodes.observe(2, [APART], massOf);
    expect(episodes.episodeOf(1, 'a')).toBeUndefined();
    episodes.observe(3, [pair()], massOf);
    expect(episodes.episodeOf(1, 'a')).not.toBe(first);
  });

  it('gives a pair that re-enters on the step it left a new episode', () => {
    const episodes = new ImpactEpisodes(RELEASE);
    episodes.observe(5, [pair()], massOf);
    const first = episodes.episodeOf(1, 'a');
    episodes.observe(5, [APART], massOf);
    episodes.observe(5, [pair()], massOf);
    expect(episodes.episodeOf(1, 'a')).not.toBe(first);
  });

  it('records the same stream whatever order the observations arrive in', () => {
    const observations = [pair({ buildId: 2 }), pair({ participantId: 'b' }), pair({ partId: 'door' }), pair()];
    const run = (order: readonly PairObservation[]) =>
      new ImpactEpisodes(RELEASE).observe(0, order, massOf).map(({ observation, episode }) => ({
        episode,
        build: observation.buildId,
        participant: observation.participantId,
        part: observation.partId,
      }));
    expect(run([...observations].reverse())).toEqual(run(observations));
  });

  it('resumes from its saved state as if it had never been interrupted', () => {
    const through = new ImpactEpisodes(RELEASE);
    const saved = new ImpactEpisodes(RELEASE);
    for (const episodes of [through, saved]) {
      episodes.observe(0, [pair()], massOf);
    }
    const resumed = new ImpactEpisodes(RELEASE, JSON.parse(JSON.stringify(saved.state())));
    const after = [pair(), RESTING, APART, pair()];
    const stream = (episodes: ImpactEpisodes) =>
      after.flatMap((observation, index) => episodes.observe(index + 1, [observation], massOf));
    expect(stream(resumed)).toEqual(stream(through));
    expect(resumed.state()).toEqual(through.state());
  });

  it('never opens more episodes than its bound and says so', () => {
    const episodes = new ImpactEpisodes(RELEASE);
    const many = Array.from({ length: IMPACT_BOUNDS.episodes + 5 }, (_, index) => pair({ participantId: `p${index}` }));
    episodes.observe(0, many, massOf);
    expect(episodes.count).toBe(IMPACT_BOUNDS.episodes);
    expect(episodes.exhausted).toBe(true);
  });
});

describe('closing windows by refusal', () => {
  it('commits only what the accepted steps measured, ends the window and keeps the episode', () => {
    const episodes = new ImpactEpisodes(RELEASE);
    episodes.observe(0, [pair()], massOf);
    expect(episodes.openWindows('a')).toHaveLength(1);
    const [commit, ...rest] = episodes.closeWindows(1, 'a', massOf);
    expect(rest).toEqual([]);
    expect(commit!.contactImpulse).toBe(100);
    expect(episodes.openWindows('a')).toEqual([]);
    expect(episodes.episodeOf(1, 'a')).toBe(commit!.episode);
    expect(episodes.closeWindows(2, 'a', massOf)).toEqual([]);
  });
});
