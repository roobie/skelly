import type { LookDefaults } from '@skelly/engine/look';
import type { RealTimestamp } from '@skelly/engine/sim';
import type { Vec3 } from '@skelly/engine/world';
import type { ActorPoseTraceSample, ActorRenderer } from '@skelly/presentation/render';
import { html, type TemplateResult } from 'lit-html';

type TraceTuning = LookDefaults['mobActors']['poseTrace'];
interface PoseFrame {
  readonly frame: number;
  readonly atRealTimestamp: RealTimestamp;
  readonly centre: Vec3;
  readonly actors: readonly ActorPoseTraceSample[];
}

interface TraceHooks {
  readonly renderer: Pick<ActorRenderer, 'poseTrace'>;
  readonly centre: () => Vec3;
  readonly tuning: TraceTuning;
}

export class ActorPoseTraceRecorder {
  private readonly hooks: TraceHooks;
  enabled = false;
  private rows: PoseFrame[] = [];
  private head = 0;
  private frame = 0;

  constructor(hooks: TraceHooks) {
    this.hooks = hooks;
  }

  toggle(): void {
    this.enabled = !this.enabled;
    if (this.enabled) {
      this.rows = [];
      this.head = 0;
      this.frame = 0;
    }
  }

  frameDrawn(now: RealTimestamp): void {
    if (!this.enabled) {
      return;
    }
    if (now < (this.rows.at(-1)?.atRealTimestamp ?? now)) {
      this.rows = [];
      this.head = 0;
    }
    const centre = this.hooks.centre();
    this.rows.push({
      frame: this.frame,
      atRealTimestamp: now,
      centre: [...centre],
      actors: this.hooks.renderer.poseTrace?.(centre, this.hooks.tuning.radiusMetres) ?? [],
    });
    this.frame += 1;
    const oldest = now - this.hooks.tuning.windowRealSeconds * 1000;
    while (this.rows[this.head]!.atRealTimestamp < oldest) {
      this.head += 1;
    }
    if (this.head > this.rows.length / 2) {
      this.rows = this.rows.slice(this.head);
      this.head = 0;
    }
  }

  get frameCount(): number {
    return this.rows.length - this.head;
  }

  export(metadata: { readonly build: string; readonly url: string; readonly start: string; readonly seed: number }) {
    return {
      ...metadata,
      tuning: this.hooks.tuning,
      rootTransformFormat: 'row-major 3x4 GPU palette, world metres',
      speedUnit: 'metres per simulation second',
      rows: this.rows.slice(this.head),
    };
  }
}

export const actorPoseTraceTemplate = (view: {
  readonly enabled: boolean;
  readonly frames: number;
  readonly toggle: () => void;
  readonly download: () => void;
}): TemplateResult => html`
  <section class="debug-actor-pose-trace" aria-label="Actor pose trace">
    <strong>Actor pose trace · ${view.frames} frames</strong>
    <div class="debug-shadow-redraws-actions">
      <button class="debug-actor-pose-trace-button" type="button" @click=${view.toggle}>${view.enabled ? 'Stop' : 'Record'}</button>
      <button class="debug-actor-pose-trace-button" type="button" @click=${view.download} ?disabled=${view.frames === 0}>Export</button>
    </div>
  </section>
`;
