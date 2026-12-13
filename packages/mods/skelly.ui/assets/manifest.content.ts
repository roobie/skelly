export default {
  sources: [
    {
      title: 'Cursor pack',
      url: 'https://opengameart.org/content/cursor-pack',
      author: 'Ivan Voirol',
      licence: 'CC0-1.0',
      download: 'cursor.png',
      files: ['assets/cursors/cursor.png'],
      changes:
        'Kept the standard top-left pointer arrow and pointing-hand sprites from cursor.png; trimmed to their silhouettes for a white difference-blended game cursor',
    },
    {
      title: 'BR project-recorded nope voice',
      url: 'https://github.com/roobie/skelly',
      author: 'BR',
      licence: 'CC0-1.0',
      download: null,
      files: ['assets/audio/player-nope-01.ogg'],
      changes:
        'Recorded by BR for the project; converted from 48 kHz stereo PCM WAV to 48 kHz mono Opus in an Ogg container without gain processing.',
    },
  ],
};
