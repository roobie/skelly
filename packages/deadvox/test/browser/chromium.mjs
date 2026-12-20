// biome-ignore-all lint/style/noProcessEnv: runner debug and D-Bus state belong in launch diagnostics
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { bufferPlaywrightDebugOutput } from './playwrightDebugBuffer.mjs';
import { collectEvidence, describeError, writeEvidence } from './stage-evidence.mjs';
import { onStageExit } from './stage-exit.mjs';
import { browserStageArgs, browserStageMode } from './stage-mode.mjs';

/**
 * @import { LaunchOptions } from 'playwright'
 * @import { BrowserStageMode } from './stage-mode.mjs'
 */

const debugChannels = new Set((process.env.DEBUG ?? '').split(/[\s,]+/).filter(Boolean));
debugChannels.add('pw:browser');
process.env.DEBUG = [...debugChannels].join(',');

const { chromium, firefox } = await import('playwright');
const playwright = { chromium, firefox };
const originalStderrWrite = process.stderr.write.bind(process.stderr);
const debugOutput = bufferPlaywrightDebugOutput(originalStderrWrite);
process.stderr.write = debugOutput.write;
onStageExit((failed) => {
  try {
    if (failed) {
      flushChromiumDebugOutput();
    } else {
      debugOutput.discard();
    }
  } finally {
    process.stderr.write = originalStderrWrite;
  }
});

export const loadPlaywright = () => playwright;

/** @param {string} executablePath */
export function chromiumExecutableInfo(executablePath) {
  try {
    const version = execFileSync(executablePath, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim();
    return { executablePath, version: version || 'unavailable: empty --version output' };
  } catch (error) {
    return {
      executablePath,
      version: `unavailable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export function flushChromiumDebugOutput() {
  debugOutput.flush(writeEvidence);
}

/**
 * @param {string} stage
 * @param {LaunchOptions & { renderMode?: BrowserStageMode | undefined }} [options]
 */
export async function launchChromium(stage, options = {}) {
  const { args, renderMode, ...launchOptions } = options;
  const executablePath = chromium.executablePath();
  const executable = chromiumExecutableInfo(executablePath);
  try {
    return await chromium.launch({
      ...launchOptions,
      ...(browserStageMode(stage, renderMode) === 'pixel' ? { channel: 'chromium' } : {}),
      args: browserStageArgs(stage, args, renderMode),
    });
  } catch (error) {
    collectEvidence([
      [
        'Chromium launch failure',
        () =>
          writeEvidence(
            `CHROMIUM_LAUNCH_FAILURE ${JSON.stringify({
              stage,
              source: 'playwright-managed',
              ...executable,
              DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? null,
              error: describeError(error),
            })}\n`,
          ),
      ],
      ['browser log', flushChromiumDebugOutput],
    ]);
    throw error;
  }
}
