// Each class's lift is about 1 / relative density - 1 for what the gear is mostly made of, so a gram of steel pulls a
// swimmer down where a gram of timber holds them up. Categories are a first guess; an item made of something else
// names its own class.
export default {
  buoyancyClasses: [
    { id: 'metal', liftPerGram: -0.85, categories: ['tool', 'weapon', 'ammo'] },
    { id: 'mineral', liftPerGram: -0.6, categories: ['battery'] },
    { id: 'textile', liftPerGram: -0.3, categories: ['clothing', 'bag'] },
    {
      id: 'provisions',
      liftPerGram: -0.1,
      categories: ['food', 'drink', 'medical', 'book', 'note', 'misc', 'material', 'light'],
    },
    { id: 'wood', liftPerGram: 0.6 },
  ],
};
