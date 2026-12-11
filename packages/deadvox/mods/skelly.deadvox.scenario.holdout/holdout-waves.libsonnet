// Holdout's wave director, for a run starting at Holdout's start row's time of day; the rules it keeps are in
// `packages/deadvox/docs/holdout.md`, "Waves and attention".
function(startTimeGameTimeOfDay)
local day = 24;
local clock = std.split(startTimeGameTimeOfDay, ':');
// While held to night, a wave is due by the first midnight after its slot starts, so it lands on that same night: it
// never slips into the next slot's night, and the first probe lands on the first night. Once the hold ends, a wave may
// be due at any point of its slot, so any hour of the day.
local toMidnight = day - std.parseInt(clock[0]) - std.parseInt(clock[1]) / 60;
local nightHeld = {
  phases: ['night'], phasesUntilGameHours: 5 * day,
  heldWithin: { fromGameHours: 0.1, toGameHours: toMidnight },
  within: { fromGameHours: 0.1, toGameHours: day },
};
// The loot-bearing shamblers fight as shamblers, so they cost the same; a military one waits for the run to age.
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
  edges: ['north_side', 'east_side', 'south_side', 'west_side', 'road_in', 'road_out'],
  horizonGameHours: 365 * day,
  slotGameHours: day,
  threat: [
    { atGameHours: 0, threat: 12 },
    { atGameHours: 10 * day, threat: 40 },
    { atGameHours: 30 * day, threat: 100 },
    { atGameHours: 90 * day, threat: 240 },
  ],
  beats: [
    nightHeld + {
      id: 'big', firstSlot: 3,
      gaps: [{ slots: 3, weight: 2 }, { slots: 4, weight: 1 }],
      share: [0.7, 1],
    },
    nightHeld + {
      id: 'probe', firstSlot: 0,
      gaps: [{ slots: 1, weight: 4 }, { slots: 2, weight: 1 }],
      share: [0.15, 0.3],
    },
  ],
  roster: roster,
};
{
  normal: normal,
  // Holdout's probes on the real site with no wait for night, each due within a minute of its slot's start.
  debug: normal + {
    local probe = normal.beats[1],
    beats: [{
      id: 'debug', firstSlot: probe.firstSlot, gaps: probe.gaps, share: probe.share,
      within: { fromGameHours: 0.05, toGameHours: 0.1 },
    }],
  },
  // Every kind from the start, a mixed wave every couple of minutes; see the waves look's README.
  look: normal + {
    horizonGameHours: 1.5, slotGameHours: 0.25,
    threat: [{ atGameHours: 0, threat: 40 }],
    beats: [{
      id: 'look', firstSlot: 0, gaps: [{ slots: 1, weight: 1 }], share: [0.8, 1],
      within: { fromGameHours: 0.05, toGameHours: 0.1 },
    }],
    roster: [row + { unlockGameHours: 0 } for row in roster],
  },
}
