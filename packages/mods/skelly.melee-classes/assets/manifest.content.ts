export default {
  sources: [
    {
      title: 'Light wooshes',
      url: 'https://freesound.org/people/florianreichelt/sounds/447806/',
      author: 'florianreichelt',
      licence: 'CC0-1.0',
      download: '447806__florianreichelt__light-wooshes.wav',
      files: [
        'assets/audio/melee-swing-light-01.ogg',
        'assets/audio/melee-swing-light-02.ogg',
        'assets/audio/melee-swing-light-03.ogg',
      ],
      changes:
        'Three single wooshes, 4.20–4.70, 6.55–7.05 and 8.20–8.80 s, for light blades. Equal L+R downmix, mono 48 kHz Vorbis q5, float peak -2 dBFS, 20 ms tail fade.',
    },
    {
      title: 'Whoosh',
      url: 'https://freesound.org/people/qubodup/sounds/60013/',
      author: 'qubodup',
      licence: 'CC0-1.0',
      download: '60013__qubodup__whoosh.flac',
      files: ['assets/audio/melee-swing-heavy-01.ogg'],
      changes:
        'Whole file, 0–0.426 s, for heavy swings. Equal L+R downmix, mono 48 kHz Vorbis q5, float peak -2 dBFS, 20 ms tail fade.',
    },
    {
      title: 'Metal Impact',
      url: 'https://freesound.org/people/Rickplayer/sounds/530486/',
      author: 'Rickplayer',
      licence: 'CC0-1.0',
      download: '530486__rickplayer__metal-impact.mp3',
      files: ['assets/audio/melee-hit-metal-01.ogg'],
      changes:
        'The strike and its ring, 0.06–0.85 s, as a metal layer on melee hits. Mono 48 kHz Vorbis q5, float peak -2 dBFS, 20 ms tail fade.',
    },
    {
      title: 'Hitting metal pole',
      url: 'https://freesound.org/people/colorsCrimsonTears/sounds/531378/',
      author: 'colorsCrimsonTears',
      licence: 'CC0-1.0',
      download: '531378__colorscrimsontears__hitting-metal-pole.wav',
      files: ['assets/audio/melee-hit-metal-02.ogg', 'assets/audio/melee-hit-metal-03.ogg'],
      changes:
        'Single strikes 0.02–0.26 s (ring cut at the next strike) and 1.61–1.82 s (the last), as a metal layer on melee hits. Mono 48 kHz Vorbis q5, float peak -2 dBFS, 20 ms tail fade.',
    },
    {
      title: '37 hits/punches',
      url: 'https://opengameart.org/content/37-hitspunches',
      author: 'Independent.nu',
      licence: 'CC0-1.0',
      download: 'independent_nu_ljudbank-hits_and_punches.7z',
      files: [
        'assets/audio/melee-hit-01.ogg',
        'assets/audio/melee-hit-02.ogg',
        'assets/audio/melee-hit-03.ogg',
        'assets/audio/melee-hit-04.ogg',
      ],
      changes:
        'Selected seven impact variants; converted from FLAC to 24 kHz mono Opus in Ogg containers; unused source files excluded',
    },
    {
      title: '3 Melee Sounds',
      url: 'https://opengameart.org/content/3-melee-sounds',
      author: 'remaxim',
      licence: 'CC0-1.0',
      download: 'melee.zip',
      files: ['assets/audio/melee_swing-01.ogg'],
      changes:
        "Selected the generic swing recording, derived from qubodup's Swish - bamboo stick weapon swishes; trimmed leading silence, faded the tail, converted to 24 kHz mono Opus in Ogg, and applied loudness normalization plus true-peak limiting.",
    },
    {
      title: '75 CC0 Breaking/Falling/Hit SFX',
      url: 'https://opengameart.org/content/75-cc0-breaking-falling-hit-sfx',
      author: 'rubberduck',
      licence: 'CC0-1.0',
      download: 'brk.zip',
      files: ['assets/audio/melee_hit_fist-01.ogg'],
      changes:
        'Selected two wooden item-drop clips, a pouch-handling clip, and a placeholder fist hit; trimmed leading silence, faded tails, converted to 24 kHz mono Opus in Ogg, and applied loudness normalization plus true-peak limiting. The fist-hit placeholder is wired to the live and restored melee-action path when the fists profile is active.',
    },
    {
      title: '80 CC0 RPG SFX',
      url: 'https://opengameart.org/content/80-cc0-rpg-sfx',
      author: 'rubberduck',
      licence: 'CC0-1.0',
      download: '80-CC0-RPG-SFX.zip',
      files: ['assets/audio/melee-swing-01.ogg', 'assets/audio/melee-swing-02.ogg', 'assets/audio/melee-swing-03.ogg'],
      changes:
        'Selected three blade, three wood and three metal variants; converted to 24 kHz mono Opus in Ogg containers; unused source files excluded',
    },
  ],
};
