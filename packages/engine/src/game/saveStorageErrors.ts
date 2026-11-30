export type SaveStorageErrorKind =
  | 'lock'
  | 'conflict'
  | 'stale'
  | 'unacknowledged'
  | 'request-timeout'
  | 'request-failed'
  | 'backend-changed';

/** A save storage failure the caller handles by kind; the worker sends `kind` beside the message. */
export class SaveStorageError extends Error {
  readonly kind: SaveStorageErrorKind;
  constructor(kind: SaveStorageErrorKind, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SaveStorageError';
    this.kind = kind;
  }
}
