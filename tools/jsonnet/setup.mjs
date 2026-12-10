import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { download, extractTarGz, verifySha256 } from '../pinned-download.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
/**
 * runtime.json: the jrsonnet crate version, the Rust toolchain and the skelly release that `jrsonnet-build.yml` built
 * them into, and each platform archive's digest.
 * @type {{ version: string, released: string, rust: string, release: string, sha256: Record<string, string> }}
 */
const PIN = JSON.parse(readFileSync(join(SCRIPT_DIR, 'runtime.json'), 'utf8'));
const RELEASE_REPOSITORY = 'roobie/skelly';
/** @type {Partial<Record<NodeJS.Platform, string>>} */
const PLATFORM_NAMES = { linux: 'linux', darwin: 'darwin', win32: 'windows' };
/** @type {Partial<Record<NodeJS.Architecture, string>>} */
const ARCH_NAMES = { x64: 'amd64', arm64: 'arm64' };
const ARCHIVE_LABEL = 'jrsonnet archive';
// The compile cache keys each output on the import closure `jrsonnet-deps` reports; see `tools/jsonnet/compile.mjs`, `cacheKey`.
const TOOL_NAMES = ['jrsonnet', 'jrsonnet-deps'];

function executableNames() {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  return TOOL_NAMES.map((name) => `${name}${suffix}`);
}

function executablePath() {
  const platform = PLATFORM_NAMES[process.platform];
  const arch = ARCH_NAMES[process.arch];
  const platformKey = `${platform}_${arch}`;
  const expectedHash = PIN.sha256[platformKey];
  if (!(platform && arch && expectedHash)) {
    throw new Error(`Unsupported Jsonnet platform: ${process.platform}/${process.arch}`);
  }
  const directory = join(SCRIPT_DIR, 'bin', PIN.release);
  return {
    platformKey,
    expectedHash,
    archiveName: `${PIN.release}-${platformKey}.tar.gz`,
    directory,
    executables: executableNames().map((name) => join(directory, name)),
  };
}

/**
 * Both tools are present and the compiler runs and reports the pinned version. The install directory is named for the
 * release, so a binary from another release is never found there; running the compiler also catches a host that cannot
 * execute it.
 * @param {string[]} executables compiler first
 */
function installedIsPinned(executables) {
  const [compiler] = executables;
  if (compiler === undefined || !executables.every((executable) => existsSync(executable))) {
    return false;
  }
  try {
    return execFileSync(compiler, ['--version'], { encoding: 'utf8' }).includes(PIN.version);
  } catch {
    return false;
  }
}

/**
 * @param {Buffer} archive
 * @param {string} expectedHash
 * @param {string} targetDirectory
 */
export function installJsonnetArchive(archive, expectedHash, targetDirectory) {
  verifySha256(archive, expectedHash, ARCHIVE_LABEL);

  const names = executableNames();
  const { directory, unpacked } = extractTarGz(archive, names);
  try {
    for (const name of names) {
      if (!existsSync(join(unpacked, name))) {
        throw new Error(`jrsonnet archive did not contain ${name}`);
      }
    }
    mkdirSync(targetDirectory, { recursive: true });
    const executables = names.map((name) => {
      const executable = join(targetDirectory, name);
      copyFileSync(join(unpacked, name), executable);
      if (process.platform !== 'win32') {
        chmodSync(executable, 0o755);
      }
      return executable;
    });
    return executables[0];
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export async function ensureJsonnet() {
  const { platformKey, expectedHash, archiveName, directory, executables } = executablePath();
  if (installedIsPinned(executables)) {
    return executables[0];
  }

  const downloadUrl = `https://github.com/${RELEASE_REPOSITORY}/releases/download/${PIN.release}/${archiveName}`;
  const archive = await download(downloadUrl, ARCHIVE_LABEL);
  const installed = installJsonnetArchive(archive, expectedHash, directory);
  if (!installedIsPinned(executables)) {
    throw new Error(`Installed jrsonnet ${PIN.version} does not run on this host (${platformKey})`);
  }
  process.stdout.write(`Installed pinned jrsonnet ${PIN.version} for ${platformKey}.\n`);
  return installed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    await ensureJsonnet();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
