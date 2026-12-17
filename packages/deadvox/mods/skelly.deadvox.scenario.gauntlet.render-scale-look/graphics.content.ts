import actors from '../skelly.deadvox.actors/graphics-actors.json' with { type: 'json' };

const [core] = actors.graphics;
if (!core) {
  throw new Error('No actors graphics row for the render scale look');
}

// The look's whole point is the pixels at the least scale, so the range is that one scale: a setting a tester
// saved earlier cannot move it, and nothing adapts it. An override replaces the whole row, so this one starts from
// the actors pack's, itself core's with additions.
const leastScale = 0.25;

export default {
  graphics: [
    {
      ...core,
      renderScale: {
        ...core.renderScale,
        default: leastScale,
        min: leastScale,
        max: leastScale,
        adaptive: { ...core.renderScale.adaptive, enabled: false, min: leastScale, max: leastScale },
      },
    },
  ],
};
