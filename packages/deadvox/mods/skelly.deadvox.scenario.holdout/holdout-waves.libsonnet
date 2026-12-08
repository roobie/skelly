local day = 24;
local nightStart = { phases: ['night'], phasesUntilGameHours: 5 * day };
local roster = [
  { actor: 'shambler', cost: 1, unlockGameHours: 0 },
  { actor: 'crawler', cost: 1, unlockGameHours: 0 },
  { actor: 'farmer_shambler', cost: 1, unlockGameHours: 0 },
  { actor: 'worker_shambler', cost: 1, unlockGameHours: 0 },
  { actor: 'medic_shambler', cost: 1, unlockGameHours: 0 },
  { actor: 'military_shambler', cost: 1, unlockGameHours: 5 * day },
  { actor: 'runner', cost: 2, unlockGameHours: 2 * day },
  { actor: 'acid_zombie', cost: 6, unlockGameHours: 5 * day },
  { actor: 'brute_shambler', cost: 8, unlockGameHours: 7 * day },
  { actor: 'leaper', cost: 8, unlockGameHours: 9 * day },
  { actor: 'amalgam', cost: 24, unlockGameHours: 12 * day, most: 2 },
];
local normal = {
  edges: ['north_road', 'east_road', 'south_road', 'west_road'],
  horizonGameHours: 365 * day,
  slotGameHours: day,
  threat: [
    { atGameHours: 0, threat: 12 },
    { atGameHours: 10 * day, threat: 40 },
    { atGameHours: 30 * day, threat: 100 },
    { atGameHours: 90 * day, threat: 240 },
  ],
  beats: [
    nightStart + {
      id: 'big', firstSlot: 3,
      gaps: [{ slots: 3, weight: 2 }, { slots: 4, weight: 1 }],
      share: [0.7, 1], within: { fromGameHours: 0.1, toGameHours: day },
    },
    nightStart + {
      id: 'probe', firstSlot: 0,
      gaps: [{ slots: 1, weight: 4 }, { slots: 2, weight: 1 }],
      share: [0.15, 0.3], within: { fromGameHours: 0.1, toGameHours: 8 },
    },
  ],
  roster: roster,
};
{
  normal: normal,
  // The debug start retains the roster and budget mechanism but removes the wait for night.
  debug: normal + {
    beats: [{
      id: 'debug', firstSlot: 0, gaps: [{ slots: 1, weight: 1 }], share: [0.3, 0.5],
      within: { fromGameHours: 0.1, toGameHours: 0.2 },
    }],
  },
  look: normal + {
    horizonGameHours: 6, slotGameHours: 2,
    threat: [{ atGameHours: 0, threat: 40 }],
    beats: [{
      id: 'look', firstSlot: 0, gaps: [{ slots: 1, weight: 1 }], share: [0.8, 1],
      within: { fromGameHours: 0.1, toGameHours: 0.2 },
    }],
    roster: [row + { unlockGameHours: 0 } for row in roster],
  },
}
