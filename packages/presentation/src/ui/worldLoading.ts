import type { ScreenText } from '@skelly/engine/content';
import { fillText } from '@skelly/engine/text';
import { html, render } from 'lit-html';
import { requestInputUnlock } from '../presentation/input.ts';
import type { WorldLoading } from '../presentation/worldLoading.ts';
import { isOwnError } from './ownError.ts';
import { reloadPage } from './pageLoad.ts';

export function mountWorldLoading(loading: WorldLoading, text: ScreenText['worldLoading']): () => void {
  const mask = document.getElementById('world-loading')!;
  const startupProgress = document.getElementById('startup-progress')!;
  const errors = new AbortController();
  const draw = () => {
    mask.hidden = loading.ready;
    startupProgress.hidden = loading.state === 'failed';
    mask.dataset.state = loading.state;
    if (loading.state === 'ready' || loading.state === 'failed') {
      errors.abort();
    }
    let message = loading.state === 'slow' ? text.slow : text.loading;
    if (loading.state === 'failed') {
      message = fillText(text.failed, { error: loading.error });
    }
    render(
      html`
      ${startupProgress}
      <span id="world-loading-message">${message}</span>
      <button id="world-loading-reload" type="button" ?hidden=${loading.state !== 'failed' && loading.state !== 'slow'} @click=${reloadPage}>${text.reload}</button>
    `,
      mask,
    );
  };
  const fail = (error: unknown) => {
    loading.fail(error);
    requestInputUnlock();
    draw();
  };
  globalThis.addEventListener(
    'error',
    (event) => {
      if (isOwnError(event, location.origin)) {
        fail(event.error ?? event.message);
      }
    },
    { signal: errors.signal },
  );
  globalThis.addEventListener(
    'unhandledrejection',
    (event) => {
      if (isOwnError(event, location.origin)) {
        fail(event.reason);
      }
    },
    { signal: errors.signal },
  );
  draw();
  return draw;
}
