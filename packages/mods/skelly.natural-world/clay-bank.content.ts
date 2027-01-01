import natural from './natural-blocks.json' with { type: 'json' };

const mud = natural.blocks.find((block) => block.id === 'mud')!;

export default {
  blocks: [
    // Wet ground in all but colour, so a bank walks, slopes and sounds as the mud round it does.
    {
      ...mud,
      id: 'clay_bank',
      name: 'Clay bank',
      color: '#a86b49',
      dig: { timeGameMinutes: 5, outputs: [{ item: 'clay', count: 2 }] },
      // Breaking it wastes half of what careful digging gets.
      fallsTo: { yields: [{ item: 'clay', count: 1 }] },
    },
  ],
};
