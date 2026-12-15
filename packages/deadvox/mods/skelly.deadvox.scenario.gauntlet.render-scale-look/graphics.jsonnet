// The look's whole point is the pixels at the least scale, so the scale is fixed there and nothing adapts it.
// An override replaces the whole row, so this one starts from the actors pack's, itself core's with additions.
local actors = (import '../skelly.deadvox.actors/graphics-actors.jsonnet').graphics[0];
{
  graphics: [actors + {
    renderScale+: { default: 0.25, adaptive+: { enabled: false } },
  }],
}
