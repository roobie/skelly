// Two one-crate sheds whose crates hold fixed stock only, so the search look reads the same on every seed. A crate
// fills 2 × 2 × 2 cells of its palette letter.
const lootContext = { usage: ['Residential'], tier: 'Tier1' };
const crateLayer = ['.CC.', '.CC.', '....', '....'];
const shed = (id: string, items: readonly { item: string; count: number }[]) => ({
  id,
  lootContext,
  size: [4, 3, 4],
  palette: { '.': 'air', k: 'concrete', C: { furniture: 'crate', items } },
  layers: [Array.from({ length: 4 }, () => 'kkkk'), crateLayer, crateLayer],
});

export default {
  templates: [
    shed('map_search_look_larder', [{ item: 'canned_beans', count: 2 }]),
    shed('map_search_look_clinic', [{ item: 'bandage', count: 1 }]),
  ],
};
