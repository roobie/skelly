import { consumed } from '../../../../tools/content/lib/built-pack.ts';
import modelsElectricPower from '../models-electric-power.content.ts';

const release = consumed('skelly.electric-power', [modelsElectricPower]);

export const releasedFiles = release.files;

// A file has one source entry, so a layered sound names each recording it holds, with its page, in that entry.
export default {
  sources: [
    ...release.sources,
    {
      title: 'Electricity Sound Effects, SFX - Circuit breaker and The Free Firearm Sound Library, layered',
      url: 'https://opengameart.org/content/electricity-sound-effects-0',
      author:
        'BMacZero; CleytonKauffman; Ben Jaszczak, Brian Nelson, Kevin Heras and Matthew Nanney; rendered layers by BR',
      licence: 'CC0-1.0',
      download: 'spark.wav, continuousspark.wav; switch on.wav, switch off.wav; H_21P.wav, O_21P.wav (Prepared SFX)',
      files: [
        'assets/audio/laser-turret-shot-01.ogg',
        'assets/audio/laser-turret-shot-02.ogg',
        'assets/audio/laser-turret-shot-03.ogg',
      ],
      changes:
        'Three takes of one layered shot. The crack is a spark of a small Tesla coil (spark.wav, 0.12–0.32 s) at 0.72 and 0.95 of its speed, high-passed, and the sizzle after it 12 ms grains of continuousspark.wav, both by BMacZero. The bang is the first 7 ms of a near shotgun shot with a 13 ms fade, at 0.9 of its speed: H_21P.wav from 0.42 s and 3.04 s and O_21P.wav from 0.40 s, by Jaszczak, Nelson, Heras and Nanney, https://opengameart.org/content/the-free-firearm-sound-library, from the CC0 mirror https://github.com/buddingmonkey/FreeFirearmsSFXLibrary. The contactor is CleytonKauffman’s breaker (switch on.wav from 0.44 s, switch off.wav from 0.40 s) at 0.85 of its speed, https://opengameart.org/content/sfx-circuit-breaker. The shock wave, low thump, ringing housing and recharge tone are rendered. Mono 48 kHz Vorbis q5, float peak -2 dBFS, 20 ms tail fade.',
    },
    {
      title: 'SFX - Circuit breaker, under a rendered charging whine',
      url: 'https://opengameart.org/content/sfx-circuit-breaker',
      author: 'CleytonKauffman; rendered layers by BR',
      licence: 'CC0-1.0',
      download: 'switch off.wav',
      files: ['assets/audio/laser-turret-lock-01.ogg'],
      changes:
        'The relay is the breaker’s snap from 0.40 s at 1.5 times its speed; the growl and the whine that climb over 0.66 s are rendered. Mono 48 kHz Vorbis q5, float peak -2 dBFS, 20 ms tail fade.',
    },
  ],
};
