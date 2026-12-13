export default {
  sources: [
    {
      title: 'Different steps on wood, stone, leaves, gravel and mud',
      url: 'https://opengameart.org/content/different-steps-on-wood-stone-leaves-gravel-and-mud',
      author: 'TinyWorlds',
      licence: 'CC0-1.0',
      download: '[kdd]DifferentSteps_0.zip',
      files: [
        'assets/audio/footstep-wood-01.ogg',
        'assets/audio/footstep-wood-02.ogg',
        'assets/audio/footstep-wood-03.ogg',
        'assets/audio/footstep-stone-01.ogg',
        'assets/audio/footstep-leaves-01.ogg',
        'assets/audio/footstep-mud-01.ogg',
      ],
      changes:
        'Selected wood, stone, leaves and mud steps; converted to mono Opus in Ogg containers; unused gravel sample excluded because the game has no gravel block',
    },
    {
      title: "Fantozzi's Footsteps (Grass/Sand & Stone)",
      url: 'https://opengameart.org/content/fantozzis-footsteps-grasssand-stone',
      author: 'Fantozzi',
      licence: 'CC0-1.0',
      download: 'Fantozzi-footsteps.7z',
      files: [
        'assets/audio/footstep-grass-sand-01.ogg',
        'assets/audio/footstep-grass-sand-02.ogg',
        'assets/audio/footstep-grass-sand-03.ogg',
        'assets/audio/footstep-grass-sand-04.ogg',
        'assets/audio/footstep-grass-sand-05.ogg',
        'assets/audio/footstep-grass-sand-06.ogg',
        'assets/audio/footstep-stone-02.ogg',
        'assets/audio/footstep-stone-03.ogg',
        'assets/audio/footstep-stone-04.ogg',
        'assets/audio/footstep-stone-05.ogg',
        'assets/audio/footstep-stone-06.ogg',
      ],
      changes:
        'Selected six grass/sand and five stone steps (the source says its sand steps also sound like grass); converted from FLAC to mono Opus in Ogg containers; unused sixth stone sample excluded',
    },
    {
      title: '100 CC0 SFX #2',
      url: 'https://opengameart.org/content/100-cc0-sfx-2',
      author: 'rubberduck',
      licence: 'CC0-1.0',
      download: 'sfx_100_v2.zip',
      files: [
        'assets/audio/footstep-mud-02.ogg',
        'assets/audio/footstep-mud-03.ogg',
        'assets/audio/footstep-mud-04.ogg',
      ],
      changes:
        'Selected three wet-footstep variations (sfx100v2_footstep_wet_01–03.ogg); converted from stereo 48 kHz Vorbis to mono 48 kHz Opus in Ogg containers without loudness normalization; sfx100v2_misc_36.ogg kept byte-identical as received and renamed player-block-full-01.ogg; unused source effects excluded',
    },
    {
      title: 'Thwack Sounds',
      url: 'https://opengameart.org/content/thwack-sounds',
      author: 'Jordan Irwin (AntumDeluge)',
      licence: 'CC0-1.0',
      download: 'thwack.zip',
      files: ['assets/audio/door_blocked_close-01.ogg'],
      changes:
        'Converted the selected PCM WAV; trimmed leading silence, faded the tail, converted to 24 kHz mono Opus in Ogg, and applied loudness normalization plus true-peak limiting.',
    },
    {
      title: '75 CC0 Breaking/Falling/Hit SFX',
      url: 'https://opengameart.org/content/75-cc0-breaking-falling-hit-sfx',
      author: 'rubberduck',
      licence: 'CC0-1.0',
      download: 'brk.zip',
      files: ['assets/audio/item_drop_wood-01.ogg', 'assets/audio/item_drop_wood-02.ogg'],
      changes:
        'Selected two wooden item-drop clips, a pouch-handling clip, and a placeholder fist hit; trimmed leading silence, faded tails, converted to 24 kHz mono Opus in Ogg, and applied loudness normalization plus true-peak limiting. The fist-hit placeholder is wired to the live and restored melee-action path when the fists profile is active.',
    },
  ],
};
