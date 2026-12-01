{
  pools: [{
    id: 'mana',
    name: 'Mana',
    maximum: 30,
    recovery: { clock: 'game', perGameHour: 6 },
    attributes: {
      maximum: { intellect: { exponent: 1 } },
      recovery: { intellect: { exponent: 1 } },
    },
  }],
}
