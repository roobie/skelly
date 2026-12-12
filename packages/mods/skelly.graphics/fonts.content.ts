export default {
  fonts: [
    {
      id: 'jersey10',
      capability: 'signLettering',
      file: 'assets/fonts/jersey10-regular.ttf',
      // Jersey 10 draws each of its pixels 75 units wide on a 1400-unit em.
      emPixels: 1400 / 75,
      rasterScale: 3,
      marginBlocks: 0.08,
      ink: { light: '#ece4cf', dark: '#26221c' },
    },
  ],
};
