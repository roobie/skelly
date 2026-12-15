// @vitest-environment happy-dom
import { realTimestamp } from '@skelly/engine/sim';
import { SUN_CASTER_CLASSES } from '@skelly/presentation/render';
import { render } from 'lit-html';
import { expect, it } from 'vitest';
import { ShadowRedrawRecorder, shadowRedrawsTemplate } from '../src/debug/shadowRedraws.ts';
import { SUN_SHADOW_FIXTURE } from './lookFixture.ts';

it('shows scratch measurement as off even when the recording retains earlier samples', () => {
  const recorder = new ShadowRedrawRecorder({
    engine: { config: { debug: true, startId: 'fixture', seed: 1 } } as ConstructorParameters<
      typeof ShadowRedrawRecorder
    >[0]['engine'],
    sim: { paused: false, compression: { c: 1 } },
    tuning: SUN_SHADOW_FIXTURE,
  });
  const host = document.createElement('div');
  const draw = () =>
    render(
      shadowRedrawsTemplate({
        measureScratch: recorder.measureScratch,
        toggleScratch: () => {
          recorder.toggleScratch();
          draw();
        },
        counts: recorder.counts(),
        thresholds: SUN_SHADOW_FIXTURE.redraw,
        phase: undefined,
        phaseKey: '',
        status: '',
        cyclePhase: () => undefined,
        copy: () => undefined,
        download: () => undefined,
      }),
      host,
    );
  const rowsForClass = (label: string) =>
    [...host.querySelectorAll('span')].filter((row) => row.textContent?.includes(label));
  const toggle = () => host.querySelector<HTMLButtonElement>('button[aria-pressed]')!;
  draw();
  expect(toggle().getAttribute('aria-pressed')).toBe('false');
  for (const label of Object.values(SUN_CASTER_CLASSES)) {
    expect(rowsForClass(label)).toHaveLength(0);
  }
  toggle().click();
  expect(recorder.measureScratch).toBe(true);
  expect(toggle().getAttribute('aria-pressed')).toBe('true');
  recorder.drew({ kind: 'refresh', mapMissing: false, cpuRealMs: 1, scratchCpuRealMs: { figures: 2 } });
  recorder.frameDrawn(realTimestamp(0));
  draw();
  for (const label of Object.values(SUN_CASTER_CLASSES)) {
    expect(rowsForClass(label)).toHaveLength(1);
  }
  expect(recorder.counts().scratchCpuRealMs.figures.samples).toBe(1);
  toggle().click();
  expect(recorder.measureScratch).toBe(false);
  expect(toggle().getAttribute('aria-pressed')).toBe('false');
  for (const label of Object.values(SUN_CASTER_CLASSES)) {
    expect(rowsForClass(label)).toHaveLength(0);
  }
  expect(recorder.counts().scratchCpuRealMs.figures.samples).toBe(1);
});
