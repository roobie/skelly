import { readdirSync, readFileSync } from 'node:fs';
import { join, normalize, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SOURCE_ROOTS } from '../../../tools/jsonnet/index.mjs';

// The projects are independent on purpose (root README): deadvox copies, it never imports from
// the gun, thing or vehicle authoring tool, mobgen or site.
const ROOTS = ['src', 'test', 'tools'];
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist']);
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const SIBLING = /(^|[\\/])(gun-authoring-tool|thing-authoring-tool|vehicle-authoring-tool|mobgen|site)([\\/]|$)/;
// Shared root tooling any package may import, as repository paths: the Jsonnet compiler's entry, and
// the Lit check's whole install, which lives at the root so every package's UI can use it, and the
// Pages analytics injector, which Vite builds and playtest publication must share so the script and
// badge stay one definition, and the pinned download seed, which every job that sets up a second checkout shares,
// the main first-mesh reference among them.
const SHARED_ROOT_TOOLS = [
  'tools/jsonnet/index.mjs',
  'tools/lit-check/',
  'tools/pages-analytics/index.ts',
  'tools/pinned-download-cache.mjs',
];
const REPOSITORY_ROOT = join('..', '..');
// Static `from '…'`, side-effect `import '…'`, dynamic `import('…')` and `require('…')`.
const SPECIFIER = /\b(?:from\s*|import\s*\(?\s*|require\s*\(\s*)(['"`])([^'"`\n]+)\1/g;

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return SKIPPED_DIRECTORIES.has(entry.name) ? [] : sourceFiles(path);
    }
    return SOURCE_FILE.test(entry.name) ? [path] : [];
  });

const escapesProject = (file: string, specifier: string): boolean => {
  if (SIBLING.test(specifier)) {
    return true;
  }
  if (!specifier.startsWith('.')) {
    return false;
  }
  const target = normalize(join(file, '..', specifier));
  const fromProject = relative('.', target);
  // Shared mods hold content this project loads, not sibling source.
  if (fromProject.startsWith(`..${sep}mods${sep}`) && fromProject.endsWith('.json')) {
    return false;
  }
  return fromProject === '..' || fromProject.startsWith(`..${sep}`);
};

const CONTENT_MODULE_SUFFIX = '.content.ts';

/** Whether a project file is a content module: one the content compile evaluates, under one of its source roots. */
const contentModule = (file: string): boolean => {
  const fromRepository = relative(REPOSITORY_ROOT, file).split(sep).join('/');
  return (
    file.endsWith(CONTENT_MODULE_SUFFIX) && SOURCE_ROOTS.some((root: string) => fromRepository.startsWith(`${root}/`))
  );
};

const READER_FIXTURE_HELPERS = [
  'tools/content/lib/pack-manifest.ts',
  'tools/content/lib/built-pack.ts',
  'tools/content/lib/used-models.ts',
  'tools/content/lib/item-policy.ts',
];
// Practice starts only from the launcher, so its browser stage follows the launcher's real link, not a copy of it.
const LAUNCHER_LINKS = 'site/deadvoxLink.js';

/** Whether a relative specifier names shared root tooling available to this file. */
const sharedRootTool = (file: string, specifier: string): boolean => {
  if (!specifier.startsWith('.')) {
    return false;
  }
  const fromRepository = relative(REPOSITORY_ROOT, normalize(join(file, '..', specifier)))
    .split(sep)
    .join('/');
  // Reader fixtures build manifests and content with the same helpers as authored packs. The game reads only compiled JSON.
  if (file.startsWith(`test${sep}`) && READER_FIXTURE_HELPERS.includes(fromRepository)) {
    return true;
  }
  if (file.startsWith(join('test', 'browser', sep)) && fromRepository === LAUNCHER_LINKS) {
    return true;
  }
  // A content module runs only in the content compile, which writes the JSON the game reads, so it shares the content
  // libraries as Jsonnet sources share `tools/jsonnet/lib`.
  if (contentModule(file) && fromRepository.startsWith('tools/content/lib/')) {
    return true;
  }
  return SHARED_ROOT_TOOLS.some((tool) =>
    tool.endsWith('/') ? fromRepository.startsWith(tool) : fromRepository === tool,
  );
};

describe('deadvox stays independent of its sibling projects', () => {
  const files = ROOTS.flatMap(sourceFiles);

  it('scans the project source roots', () => {
    expect(files).toContain('src/product/content.ts');
    expect(files).toContain('test/importBoundary.test.ts');
  });

  it('imports no sibling source, allowing only shared root tooling', () => {
    const offenders = files.flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(SPECIFIER)]
        .map((match) => match[2] ?? '')
        .filter((specifier) => escapesProject(file, specifier) && !sharedRootTool(file, specifier))
        .map((specifier) => `${file}: ${specifier}`),
    );
    expect(offenders).toEqual([]);
  });

  // A game file that imported a content module would bundle the content libraries it imports.
  it('imports content modules only from other content modules', () => {
    const offenders = files.flatMap((file) =>
      contentModule(file)
        ? []
        : [...readFileSync(file, 'utf8').matchAll(SPECIFIER)]
            .map((match) => match[2] ?? '')
            .filter((specifier) => specifier.endsWith(CONTENT_MODULE_SUFFIX))
            .map((specifier) => `${file}: ${specifier}`),
    );
    expect(offenders).toEqual([]);
  });

  it('recognises escaping specifiers', () => {
    expect(escapesProject('src/a.ts', 'gun-authoring-tool/src/x.ts')).toBe(true);
    expect(escapesProject('src/a.ts', '../../README.md')).toBe(true);
    expect(escapesProject('src/game/a.ts', '../../../mobgen/x')).toBe(true);
    expect(escapesProject('src/a.ts', 'site/x')).toBe(true);
    expect(escapesProject('src/game/a.ts', '../core/x.ts')).toBe(false);
    expect(escapesProject('test/a.ts', '../src/core/x.ts')).toBe(false);
    expect(escapesProject('test/a.ts', '../../testTemp.ts')).toBe(true);
    expect(escapesProject('src/a.ts', 'three')).toBe(false);
    expect(escapesProject('test/fixtures/a.ts', '../../../mods/fixture.mod/rows.json')).toBe(false);
    expect(escapesProject('test/fixtures/a.ts', '../../../mods/fixture.mod/source.ts')).toBe(true);
  });

  it('recognises shared root tooling and nothing else under the root tools', () => {
    expect(sharedRootTool('test/a.ts', '../../../tools/jsonnet/index.mjs')).toBe(true);
    expect(sharedRootTool(join('test', 'a.ts'), '../../../tools/content/lib/pack-manifest.ts')).toBe(true);
    expect(sharedRootTool(join('src', 'a.ts'), '../../../tools/content/lib/pack-manifest.ts')).toBe(false);
    expect(sharedRootTool(join('src', 'config', 'a.content.ts'), '../../../../tools/content/lib/start-kit.ts')).toBe(
      true,
    );
    expect(sharedRootTool(join('src', 'product', 'a.content.ts'), '../../../../tools/content/lib/start-kit.ts')).toBe(
      false,
    );
    expect(sharedRootTool('test/fixtures/a.ts', '../../../../tools/lit-check/inputGuard.ts')).toBe(true);
    expect(sharedRootTool('test/a.ts', '../../../tools/jsonnet/compile.mjs')).toBe(false);
    expect(sharedRootTool('test/a.ts', '../../../tools/lit-checker/x.ts')).toBe(false);
    expect(sharedRootTool('test/a.ts', '../../../tools/zero-drift-check.mjs')).toBe(false);
  });
});
