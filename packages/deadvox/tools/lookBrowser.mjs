// biome-ignore-all lint/suspicious/noConsole: CLI tools report the renderer on stderr
// The browser a local look or sheet tool draws in: the host's GPU when it has one, else SwiftShader. Why:
// `docs/browser-ci.md`, "Local looks". CI stages launch their own browser and never come through here.

import { hostGpuArgs } from '../test/browser/stage-mode.mjs';

/** @import { Browser } from 'playwright' */

const software = /swiftshader|llvmpipe|software|lavapipe/i;

/**
 * A browser that cannot answer is closed here, so no caller is left holding one that keeps the tool from exiting.
 *
 * @param {Browser} browser
 */
async function rendererOf(browser) {
  try {
    const page = await browser.newPage();
    const renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const info = gl?.getExtension('WEBGL_debug_renderer_info');
      return info ? String(gl?.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    });
    await page.close();
    return renderer;
  } catch (error) {
    await browser.close();
    throw error;
  }
}

/**
 * @param {(args: string[]) => Promise<Browser>} launch launches with these graphics arguments added; none draws on
 *   SwiftShader
 * @returns {Promise<Browser>}
 */
export async function launchLookBrowser(launch) {
  try {
    const browser = await launch([...hostGpuArgs]);
    const renderer = await rendererOf(browser);
    if (renderer && !software.test(renderer)) {
      console.error(`renderer: ${renderer}`);
      return browser;
    }
    await browser.close();
  } catch (error) {
    console.error(`no host GPU: ${error instanceof Error ? error.message.split('\n')[0] : error}`);
  }
  const browser = await launch([]);
  console.error(`renderer: ${await rendererOf(browser)}`);
  return browser;
}
