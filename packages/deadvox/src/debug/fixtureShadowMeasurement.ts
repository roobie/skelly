import { placedLightEntries, toggleLight } from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';
import type { DebugHooks } from '@skelly/presentation/debug';
import type { ShadowRedrawRecorder } from './shadowRedraws.ts';
import { skyRendererIdentity } from './skyRouteObserver.ts';

export function fixtureShadowMeasurement(
  hooks: DebugHooks,
  recorder: ShadowRedrawRecorder | undefined,
  freeze: { get: () => boolean; set: (value: boolean) => void },
  output: { download: (json: string) => void; address: () => { build: string; url: string } },
): () => void {
  return () => {
    const { engine, body, input, inventory, capsuleShadows } = hooks;
    const plan = engine.registry.starts.get(engine.config.startId)?.fixtureShadowMeasurement;
    const { mood } = engine;
    if (!(plan && recorder && engine.renderer && mood && capsuleShadows)) {
      hooks.showNotice('Fixture measurement needs the lamp-crowd look start');
      return;
    }
    if (recorder.measuringFixtures) {
      return;
    }
    const previous = {
      pos: [...body.pos] as Vec3,
      vel: [...body.vel] as Vec3,
      onGround: body.onGround,
      yaw: input.yaw,
      pitch: input.pitch,
      frozen: freeze.get(),
      fixtures: capsuleShadows.fixtures,
      torch: hooks.flashlight.strength,
    };
    const lights = placedLightEntries(inventory)
      .filter(({ item }) => item.on)
      .map(({ item }) => item);
    const darkened: typeof lights = [];
    const restore = () => {
      body.pos = previous.pos;
      body.vel = previous.vel;
      body.onGround = previous.onGround;
      input.yaw = previous.yaw;
      input.pitch = previous.pitch;
      freeze.set(previous.frozen);
      capsuleShadows.fixtures = previous.fixtures;
      hooks.flashlight.strength = previous.torch;
      for (const light of darkened) {
        toggleLight(inventory.registry, light, hooks.sim.calendar);
      }
    };
    for (const light of lights) {
      const reason = toggleLight(inventory.registry, light, hooks.sim.calendar);
      if (reason) {
        restore();
        hooks.showNotice(reason);
        return;
      }
      darkened.push(light);
    }
    freeze.set(true);
    hooks.flashlight.strength = 0;
    // A single run must not compare different pixel counts as adaptation responds to its cases.
    mood.setRenderScale(mood.renderScale);
    const hardware = skyRendererIdentity(engine.renderer);
    const gl = engine.renderer.getContext();
    const limits = {
      fragmentUniformVectors: gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS),
      varyingVectors: gl.getParameter(gl.MAX_VARYING_VECTORS),
    };
    try {
      recorder.startFixtureMeasurement(
        plan,
        (pose, fixtures) => {
          body.pos = pose.position.map((axis) => axis / engine.config.scale.blockSize) as Vec3;
          body.vel = [0, 0, 0];
          input.yaw = pose.yaw;
          input.pitch = pose.pitch;
          capsuleShadows.fixtures = fixtures;
        },
        () => {
          restore();
          output.download(
            JSON.stringify({
              ...recorder.export(output.address()),
              hardware,
              limits,
              renderScale: mood.renderScale,
              playerLights: 'off during measurement',
            }),
          );
        },
      );
    } catch (error) {
      restore();
      throw error;
    }
  };
}
