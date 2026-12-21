// Browser stages are test runs, so the dev servers they create resolve the framework packages' test-only subpaths
// as the unit tests do; the product dev server and build never load this module. See
// `docs/decisions/0009-content-defined-products.md`, "Package boundaries".
import { createServer as createNetServer } from 'node:net';
import { stripVTControlCharacters } from 'node:util';
import { createLogger, createServer, defaultClientConditions, defaultServerConditions, mergeConfig } from 'vite';
import { writeEvidence } from './stage-evidence.mjs';
import { onStageExit } from './stage-exit.mjs';

/**
 * @import { InlineConfig, Logger, LogLevel, Plugin, ViteDevServer } from 'vite'
 */

const TEST_CONDITION = 'skelly-test';
// The URL prefix page code puts before a framework package specifier, e.g.
// `/@stage/@skelly/engine/internal/core/x.ts`.
const PAGE_PREFIX = '/@stage/';
const PAGE_MODULE = '\0stage-package:';
const PACKAGE_SPECIFIERS = ['@skelly/engine/', '@skelly/presentation/'];
/** @param {string} specifier */
const packageSpecifier = (specifier) => PACKAGE_SPECIFIERS.some((prefix) => specifier.startsWith(prefix));

/**
 * Code a stage runs in the page imports a framework package module as `/@stage/<package specifier>`. A plain
 * `/@id/` URL would load a second copy of the module beside the one the game imports; this serves a module that
 * re-exports the game's copy instead, so the page and the game share its classes and state. Framework modules have
 * no default export.
 * @returns {Plugin}
 */
function pagePackageModules() {
  return {
    name: 'skelly:stage-package-modules',
    enforce: 'pre',
    resolveId(id) {
      return id.startsWith(PAGE_PREFIX) && packageSpecifier(id.slice(PAGE_PREFIX.length))
        ? `${PAGE_MODULE}${id.slice(PAGE_PREFIX.length)}`
        : undefined;
    },
    async load(id) {
      if (!id.startsWith(PAGE_MODULE)) {
        return;
      }
      // The id can also arrive as a raw `/@id/` URL, so the specifier is checked again here.
      const specifier = id.slice(PAGE_MODULE.length);
      if (!packageSpecifier(specifier)) {
        throw new Error(`A stage page may load only framework package modules, not ${specifier}`);
      }
      const resolved = await this.resolve(specifier, undefined, { skipSelf: true });
      if (!resolved) {
        throw new Error(`Cannot resolve ${specifier} for a stage page`);
      }
      return `export * from ${JSON.stringify(resolved.id)};\n`;
    },
  };
}

/**
 * A stage's inline Vite config with the test-only condition added to page and server resolution.
 * @param {InlineConfig} config
 * @returns {InlineConfig}
 */
export const stageServerConfig = (config) =>
  mergeConfig(config, {
    plugins: [pagePackageModules()],
    // The modules a stage imports into a page are no HTML entry's imports, so a cold cache would otherwise bundle
    // their dependencies mid-stage.
    optimizeDeps: { entries: ['*.html', 'test/browser/**/*.ts'] },
    resolve: { conditions: [...defaultClientConditions, TEST_CONDITION] },
    ssr: { resolve: { conditions: [...defaultServerConditions, TEST_CONDITION] } },
  });

const MAX_LOG_LINES = 512;
/** @type {string[]} */
const serverLog = [];

/** Writes out the info-level log every stage server kept, for a failure. */
export const flushStageServerLog = () => {
  const lines = serverLog.splice(0);
  writeEvidence(lines.map((line) => `STAGE_SERVER_LOG ${line}\n`).join(''));
};
onStageExit((failed) => {
  if (failed) {
    flushStageServerLog();
  } else {
    serverLog.length = 0;
  }
});

/**
 * A server restart, page reload or dependency re-optimisation is logged at info level, below the level a stage
 * prints, so the server keeps its whole log for a failure to show.
 * @param {LogLevel | undefined} level The level the stage prints as it runs.
 * @returns {Logger}
 */
const keptLogger = (level) => {
  const live = createLogger(level, { allowClearScreen: false });
  /**
   * @param {string} type
   * @param {string} message
   */
  const keep = (type, message) => {
    serverLog.push(`${new Date().toISOString()} ${type} ${stripVTControlCharacters(message)}`);
    if (serverLog.length > MAX_LOG_LINES) {
      serverLog.shift();
    }
  };
  return {
    info(message, options) {
      keep('info', message);
      live.info(message, options);
    },
    warn(message, options) {
      keep('warn', message);
      live.warn(message, options);
    },
    warnOnce(message, options) {
      keep('warn', message);
      live.warnOnce(message, options);
    },
    error(message, options) {
      keep('error', message);
      live.error(message, options);
    },
    clearScreen(type) {
      live.clearScreen(type);
    },
    hasErrorLogged(error) {
      return live.hasErrorLogged(error);
    },
    get hasWarned() {
      return live.hasWarned;
    },
  };
};

/**
 * A free TCP port on `host`, or on every address when it is undefined.
 * @param {string | undefined} host
 * @returns {Promise<number>}
 */
const freePort = (host) =>
  new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, host, () => {
      const address = probe.address();
      probe.close(() =>
        address && typeof address !== 'string' ? resolve(address.port) : reject(new Error('No TCP port')),
      );
    });
  });

/**
 * Vite writes the port it is configured with into the page's HMR client before it listens, so port 0 would point
 * the client's fallback socket at `ws://host:0`, which a browser refuses, and a page that missed its first socket
 * would never reconnect. A stage that asks for any free port therefore gets one chosen before Vite starts. Another
 * process can still take it before Vite binds; `strictPort` turns that race into a loud failure instead of a server
 * on a port the client does not know. A config for another revision's Vite takes it too, so every stage server
 * chooses its port the same way.
 * @param {InlineConfig} config
 * @returns {Promise<InlineConfig>}
 */
export const withChosenPort = async (config) =>
  config.server?.port === 0 && !config.server.middlewareMode
    ? mergeConfig(config, {
        server: {
          port: await freePort(typeof config.server.host === 'string' ? config.server.host : undefined),
          strictPort: true,
        },
      })
    : config;

/**
 * The dev server every browser stage creates. It keeps its info-level log for a failure; see `flushStageServerLog`.
 * @param {InlineConfig} config
 * @returns {Promise<ViteDevServer>}
 */
export const createStageServer = async (config) =>
  createServer({
    ...stageServerConfig(await withChosenPort(config)),
    customLogger: config.customLogger ?? keptLogger(config.logLevel),
  });

/**
 * The TCP port a listening stage server took.
 * @param {Pick<ViteDevServer, 'httpServer'>} server
 * @returns {number}
 */
export const listeningPort = (server) => {
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') {
    throw new Error('The stage server does not listen on a TCP port');
  }
  return address.port;
};
