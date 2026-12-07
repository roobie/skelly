/** The dev server's message to open pages about a Jsonnet recompile it started on a source edit. */
export const CONTENT_COMPILE_EVENT = 'skelly:content-compile';

export type ContentCompileEvent =
  | { phase: 'started' }
  /** `changed` counts the outputs the compile rewrote; Vite's own update carries them to the page. */
  | { phase: 'compiled'; changed: number }
  | { phase: 'failed'; message: string };

declare module 'vite/types/customEvent.d.ts' {
  interface CustomEventMap {
    'skelly:content-compile': ContentCompileEvent;
  }
}
