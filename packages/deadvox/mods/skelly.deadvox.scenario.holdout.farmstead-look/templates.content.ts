// The yard where the farm works: one course of gravel in the open ground between the barns, the plot and the
// house gate, laid in place of the land's grass. A cell is half a metre.
const gravel = (id: string, width: number, depth: number) => ({
  id,
  lootContext: { usage: [], tier: 'Tier1' },
  size: [width, 1, depth],
  palette: { g: 'gravel' },
  layers: [Array.from({ length: depth }, () => 'g'.repeat(width))],
});

export default {
  templates: [gravel('farm_gravel_apron', 28, 44), gravel('farm_gravel_lane', 40, 12)],
};
