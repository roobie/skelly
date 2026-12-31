import { solidFill } from '../../../tools/content/lib/furniture-shape.ts';
import { itemPack } from '../../../tools/content/lib/item-policy.ts';
import { mountSocket } from '../../../tools/content/lib/power-socket.ts';

// Plug, unplug, snap, click and relay are one-shots: no tremolo, loop or sustain beyond the strike, so each ends in
// silence. Each overrides the settings below it; the rest of a preset is jfxr's neutral defaults.
const jfxr = (name: string, overrides: Record<string, number | string | boolean>) => ({
  _version: 1,
  _name: name,
  _locked: [],
  sampleRate: 44_100,
  attack: 0,
  sustain: 0.02,
  sustainPunch: 0,
  decay: 0.1,
  tremoloDepth: 0,
  tremoloFrequency: 10,
  frequency: 200,
  frequencySweep: 0,
  frequencyDeltaSweep: 0,
  repeatFrequency: 0,
  frequencyJump1Onset: 33,
  frequencyJump1Amount: 0,
  frequencyJump2Onset: 66,
  frequencyJump2Amount: 0,
  harmonics: 0,
  harmonicsFalloff: 0.5,
  waveform: 'sine',
  interpolateNoise: true,
  vibratoDepth: 0,
  vibratoFrequency: 10,
  squareDuty: 50,
  squareDutySweep: 0,
  flangerOffset: 0,
  flangerOffsetSweep: 0,
  bitCrush: 16,
  bitCrushSweep: 0,
  lowPassCutoff: 22_050,
  lowPassCutoffSweep: 0,
  highPassCutoff: 0,
  highPassCutoffSweep: 0,
  compression: 1,
  normalization: true,
  amplification: 50,
  ...overrides,
});

const sound = (id: string, description: string, gain: number, preset: ReturnType<typeof jfxr>) => ({
  id,
  description,
  gain,
  pitchJitter: [0.96, 1.04],
  gainJitter: [0.9, 1.1],
  minIntervalSimSeconds: 0.05,
  category: 'world',
  noise: { enabled: false, radiusMetres: 1 },
  variants: [{ recipe: 'one_shot', jfxr: preset }],
});

const steel = '#81878b';

export default itemPack({
  powerDevices: [{ id: 'switch_box', kind: 'switch', priority: 0, cableOnly: true }],
  furniture: [
    {
      id: 'switch_box',
      name: 'Switch box',
      size: [1, 1, 1],
      color: steel,
      material: 'steel',
      massKg: 8,
      breach: { durability: 60, minimumStrength: 3.5 },
      moveSounds: { drag: 'furniture_drag', lift: 'furniture_scrape' },
      // A line comes in at one side and leaves at the other, through the toggle on the front.
      power: {
        device: 'switch_box',
        fuelLitres: 0,
        enabled: true,
        sockets: [mountSocket([0.2, 0.25, 0.5], '-x'), mountSocket([0.8, 0.25, 0.5], '+x')],
      },
      solidFill,
      shape: [
        { position: [0.2, 0, 0.25], size: [0.6, 0.5, 0.5] },
        { position: [0.18, 0.5, 0.23], size: [0.64, 0.05, 0.54], color: '#5f6468' },
        { position: [0.4, 0.17, 0.22], size: [0.2, 0.22, 0.03], color: '#26282a' },
        { position: [0.47, 0.22, 0.17], size: [0.06, 0.14, 0.05], color: '#a8432f' },
      ],
    },
  ],
  items: [
    {
      id: 'remote_control',
      name: 'Remote control',
      description: 'A handheld radio switch. Paired to a switch box, it works the box from afar.',
      category: 'misc',
      size: [1, 1],
      weight: 200,
      remote: {
        rangeMetres: 100,
        pairSimSeconds: 1,
        clickSound: 'remote_click',
        relaySound: 'switch_box_relay',
        look: { lamp: { position: [0, 0.02, -0.018], size: [0.012, 0.006, 0.012], color: '#ff5a36' } },
      },
    },
  ],
  recipes: [
    {
      id: 'build_switch_box',
      category: 'fixtures',
      tags: ['electrical', 'metal'],
      searchTerms: ['build', 'remote'],
      result: { entity: 'switch_box', count: 1 },
      placementReviewOrder: 'review-first',
      timeGameMinutes: 20,
      coreStage: 2,
      skillUnlock: { skill: 'mechanics', level: 1 },
      skills: { mechanics: 1 },
      qualities: { screwing: 1 },
      components: [
        [{ item: 'scrap_steel', count: 1 }],
        [{ item: 'copper_wire', count: 1 }],
        [{ item: 'fastener_pack', count: 1 }],
      ],
    },
    {
      id: 'make_remote_control',
      category: 'tools',
      tags: ['electrical', 'electronics'],
      searchTerms: ['remote', 'switch'],
      result: { item: 'remote_control', count: 1 },
      timeGameMinutes: 20,
      coreStage: 2,
      skillUnlock: { skill: 'mechanics', level: 1 },
      skills: { mechanics: 1 },
      qualities: { screwing: 1 },
      components: [
        [{ item: 'circuit_board', count: 1 }],
        [{ item: 'aa_battery', count: 1 }],
        [{ item: 'scrap_steel', count: 1 }],
      ],
    },
  ],
  sounds: [
    sound(
      'cable_plug',
      'A power cable plug seats in its socket.',
      0.6,
      jfxr('Plug', { frequency: 260, frequencySweep: -240, waveform: 'triangle', lowPassCutoff: 3000, decay: 0.09 }),
    ),
    sound(
      'cable_unplug',
      'A power cable plug comes out of its socket.',
      0.55,
      jfxr('Unplug', { frequency: 180, frequencySweep: 160, waveform: 'triangle', lowPassCutoff: 2600, decay: 0.08 }),
    ),
    // Short, dull and quiet: noticed near the socket, never a message.
    sound(
      'cable_snap',
      'A power cable plug is pulled out at the limit of its length.',
      0.3,
      jfxr('Snap', { waveform: 'brownnoise', sustain: 0.01, decay: 0.07, lowPassCutoff: 900, amplification: 40 }),
    ),
    sound(
      'remote_click',
      'A remote control button is pressed.',
      0.35,
      jfxr('Click', { frequency: 1800, waveform: 'square', sustain: 0.004, decay: 0.025, lowPassCutoff: 5000 }),
    ),
    sound(
      'switch_box_relay',
      'A switch box relay clunks over.',
      0.5,
      jfxr('Relay', {
        frequency: 110,
        frequencySweep: -60,
        waveform: 'sawtooth',
        sustain: 0.03,
        decay: 0.12,
        lowPassCutoff: 1400,
      }),
    ),
  ],
});
