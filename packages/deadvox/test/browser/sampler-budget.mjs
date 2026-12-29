// Guards every linked program against the fragment sampler budget a WebGL 2 device may stop at. The runner's own
// limit is higher and does not constrain its linker, so only counting shows that a narrower device would link; see
// `packages/deadvox/GRAPHICS.md`, "Fragment sampler budget".
// biome-ignore-all lint/correctness/noNodejsModules: standalone browser test helper.
// biome-ignore-all lint/suspicious/noMisplacedAssertion: imperative browser contract assertions.
import assert from 'node:assert/strict';
import process from 'node:process';

/** @import { Page } from 'playwright' */

/** The fragment texture units every WebGL 2 device guarantees (`MAX_TEXTURE_IMAGE_UNITS`'s minimum). */
export const GUARANTEED_FRAGMENT_SAMPLERS = 16;

/**
 * @typedef {object} ProgramSamplers
 * @property {string} name The program's `SHADER_NAME`, which is the material name and may be empty.
 * @property {string} type The program's `SHADER_TYPE`, the material type.
 * @property {boolean} linked
 * @property {string} log The program and shader logs of a failed link.
 * @property {number} fragment Sampler units the fragment stage may read, array sizes counted.
 * @property {number} combined Sampler units of both stages.
 * @property {number} limit The device's fragment limit.
 * @property {{ name: string, size: number, vertexOnly: boolean }[]} samplers
 */

// Runs in the page before any of its scripts, so it must not close over anything here.
const observePrograms = () => {
  const { prototype } = WebGL2RenderingContext;
  /** @type {Map<WebGLProgram, { gl: WebGL2RenderingContext, vertex: string, fragment: string }>} */
  const pending = new Map();
  /** @type {ProgramSamplers[]} */
  let audited = [];
  let unaudited = 0;
  const samplerTypes = [
    'SAMPLER_2D',
    'SAMPLER_3D',
    'SAMPLER_CUBE',
    'SAMPLER_2D_SHADOW',
    'SAMPLER_2D_ARRAY',
    'SAMPLER_2D_ARRAY_SHADOW',
    'SAMPLER_CUBE_SHADOW',
    'INT_SAMPLER_2D',
    'INT_SAMPLER_3D',
    'INT_SAMPLER_CUBE',
    'INT_SAMPLER_2D_ARRAY',
    'UNSIGNED_INT_SAMPLER_2D',
    'UNSIGNED_INT_SAMPLER_3D',
    'UNSIGNED_INT_SAMPLER_CUBE',
    'UNSIGNED_INT_SAMPLER_2D_ARRAY',
  ];

  /** @param {WebGLProgram} program */
  const audit = (program) => {
    const entry = pending.get(program);
    if (!entry) {
      return;
    }
    pending.delete(program);
    const { gl, vertex, fragment } = entry;
    if (gl.isContextLost()) {
      unaudited += 1;
      return;
    }
    const types = new Set(samplerTypes.map((name) => Reflect.get(gl, name)));
    const linked = Boolean(gl.getProgramParameter(program, gl.LINK_STATUS));
    /** @type {ProgramSamplers['samplers']} */
    const samplers = [];
    for (let i = 0; linked && i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i += 1) {
      const uniform = gl.getActiveUniform(program, i);
      if (uniform && types.has(uniform.type)) {
        // WebGL reflects no stage, so a sampler counts unless only the vertex source so much as names it.
        const [member = ''] = uniform.name.split('.');
        const [base = ''] = member.split('[');
        const word = new RegExp(`\\b${base}\\b`);
        samplers.push({
          name: uniform.name,
          size: uniform.size,
          vertexOnly: word.test(vertex) && !word.test(fragment),
        });
      }
    }
    /** @param {typeof samplers} rows */
    const units = (rows) => rows.reduce((sum, { size }) => sum + size, 0);
    const define = /** @param {string} key */ (key) =>
      new RegExp(`#define ${key}[ \\t]+(.*)`).exec(fragment)?.[1]?.trim() ?? '';
    audited.push({
      name: define('SHADER_NAME'),
      type: define('SHADER_TYPE'),
      linked,
      log: linked
        ? ''
        : [
            gl.getProgramInfoLog(program),
            ...(gl.getAttachedShaders(program) ?? []).map((shader) => gl.getShaderInfoLog(shader)),
          ].join('\n'),
      fragment: units(samplers.filter(({ vertexOnly }) => !vertexOnly)),
      combined: units(samplers),
      limit: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
      samplers,
    });
  };

  const { linkProgram, useProgram, deleteProgram } = prototype;
  prototype.linkProgram = function (program) {
    linkProgram.call(this, program);
    // The sources are read while the shaders are attached; nothing here waits for the link.
    const sources = new Map(
      (this.getAttachedShaders(program) ?? []).map((shader) => [
        this.getShaderParameter(shader, this.SHADER_TYPE),
        this.getShaderSource(shader) ?? '',
      ]),
    );
    pending.set(program, {
      gl: this,
      vertex: sources.get(this.VERTEX_SHADER) ?? '',
      fragment: sources.get(this.FRAGMENT_SHADER) ?? '',
    });
  };
  // Audited at first use, when the game has already waited for the link, and before a program can be lost.
  prototype.useProgram = function (program) {
    if (program) {
      audit(program);
    }
    useProgram.call(this, program);
  };
  prototype.deleteProgram = function (program) {
    if (program) {
      audit(program);
    }
    deleteProgram.call(this, program);
  };
  Reflect.set(globalThis, 'drainSamplerAudit', () => {
    for (const program of [...pending.keys()]) {
      audit(program);
    }
    const drained = { programs: audited, unaudited };
    audited = [];
    unaudited = 0;
    return drained;
  });
};

/**
 * Observes every program the page links. Call before the page's first navigation, and `verify` for the verdict, which
 * may follow the page's close.
 * @param {Page} page
 */
export const auditSamplers = async (page) => {
  await page.addInitScript(observePrograms);
  /** @type {ProgramSamplers[]} */
  const programs = [];
  let unaudited = 0;
  const collect = async () => {
    if (page.isClosed()) {
      return;
    }
    const drained = await page.evaluate(() =>
      /** @type {(() => { programs: ProgramSamplers[], unaudited: number }) | undefined} */ (
        Reflect.get(globalThis, 'drainSamplerAudit')
      )?.(),
    );
    // A page not yet navigated has no observer and no programs.
    programs.push(...(drained?.programs ?? []));
    unaudited += drained?.unaudited ?? 0;
  };
  // The document takes its record with it, so the page's own ways of leaving one collect first; a flow that had to
  // remember to would lose programs silently.
  const goto = page.goto.bind(page);
  const reload = page.reload.bind(page);
  const close = page.close.bind(page);
  page.goto = async (...args) => {
    await collect();
    return goto(...args);
  };
  page.reload = async (...args) => {
    await collect();
    return reload(...args);
  };
  page.close = async (...args) => {
    await collect();
    return close(...args);
  };
  /** @param {ProgramSamplers} program */
  const describe = ({ type, name, linked, fragment, combined, limit, samplers, log }) =>
    `${type || '?'} "${name}": ${linked ? '' : 'failed to link; '}${fragment} fragment samplers of ${GUARANTEED_FRAGMENT_SAMPLERS} guaranteed (${combined} in both stages, device limit ${limit}): ${samplers
      .map(
        (sampler) =>
          `${sampler.name}${sampler.size > 1 ? ` x${sampler.size}` : ''}${sampler.vertexOnly ? ' (vertex)' : ''}`,
      )
      .join(', ')}${log ? `\n${log}` : ''}`;
  return {
    /** Fails on any program a guaranteed-minimum device could not link. */
    async verify() {
      await collect();
      assert.ok(programs.length > 0, 'the sampler audit saw no program');
      assert.equal(unaudited, 0, 'programs were lost with their context before the sampler audit read them');
      const worst = Math.max(...programs.map(({ fragment }) => fragment));
      process.stdout.write(`SAMPLER_BUDGET ${JSON.stringify({ programs: programs.length, worst })}\n`);
      const failed = new Set(
        programs.filter(({ linked, fragment }) => !linked || fragment > GUARANTEED_FRAGMENT_SAMPLERS).map(describe),
      );
      assert.equal(failed.size, 0, `programs outside the fragment sampler budget:\n${[...failed].join('\n')}`);
    },
    /**
     * Fails unless some audited program read every named uniform, so a verdict cannot pass on programs too small to
     * matter.
     * @param {Readonly<Record<string, number>>} sizes Uniform name to the least array size it must have.
     */
    async witness(sizes) {
      await collect();
      const found = programs.some(({ samplers }) =>
        Object.entries(sizes).every(([wanted, size]) =>
          samplers.some(
            (sampler) => !sampler.vertexOnly && sampler.name.replace('[0]', '') === wanted && sampler.size >= size,
          ),
        ),
      );
      assert.ok(found, `no audited program reads all of ${JSON.stringify(sizes)}`);
    },
  };
};
