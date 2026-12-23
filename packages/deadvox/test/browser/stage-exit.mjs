import process from 'node:process';

let failed = false;
process.once('uncaughtExceptionMonitor', () => {
  failed = true;
});

/**
 * Runs `listener` as the stage process exits, told whether the stage failed, so buffered evidence is written out
 * only for a failure and passing runs stay quiet.
 * @param {(failed: boolean) => void} listener
 */
export const onStageExit = (listener) => {
  process.once('exit', (code) => listener(failed || Number(code) !== 0));
};
