import { type Lap, lapJson, parseLap } from './lap.ts';

/** Hands the lap to the browser as a JSON download. */
export const downloadLap = (lap: Lap): void => {
  const url = URL.createObjectURL(new Blob([lapJson(lap)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'drive-spike-lap.json';
  link.click();
  // The click starts the download from the URL before the next task, so it can be let go then.
  setTimeout(() => URL.revokeObjectURL(url));
};

/** Asks for a lap file and reads it; resolves undefined when none is chosen. */
export const chooseLap = (): Promise<Lap | undefined> =>
  new Promise((resolve, reject) => {
    const field = document.createElement('input');
    field.type = 'file';
    field.accept = 'application/json,.json';
    field.addEventListener('cancel', () => resolve(undefined));
    field.addEventListener('change', () => {
      const file = field.files?.[0];
      if (!file) {
        resolve(undefined);
        return;
      }
      file.text().then(parseLap).then(resolve, reject);
    });
    field.click();
  });
