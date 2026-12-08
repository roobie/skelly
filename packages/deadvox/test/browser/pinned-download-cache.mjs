// Lets a second checkout in one job set up from the downloads the first checkout's job restored, so its setup
// contacts no release for a pin the two share; see `docs/browser-ci.md`, "Pinned download cache".
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const ACTION = '.github/actions/pinned-downloads/action.yml';

/**
 * Copies into the checkout at `target` each directory its own pinned-downloads action caches that the checkout at
 * `source` holds. The target's setup checks every copied file against its own pins and downloads what does not match,
 * so a copy never stands in for a file of another pin.
 * @param {string} source
 * @param {string} target
 */
export function seedPinnedDownloads(source, target) {
  /** @type {{ runs: { steps: { with?: { path?: string } }[] } }} */
  const action = parse(readFileSync(join(target, ACTION), 'utf8'));
  for (const step of action.runs.steps) {
    const path = step.with?.path;
    if (path !== undefined && existsSync(join(source, path))) {
      cpSync(join(source, path), join(target, path), { recursive: true });
    }
  }
}
