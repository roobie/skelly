local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local base = import 'packages/mods/skelly.body/body.jsonnet';
local progression = (import 'packages/mods/skelly.progression/progression.jsonnet').skillProgression[0];
local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local electronics = (import 'packages/mods/skelly.electronics/electronics-items.jsonnet').items;
function(starved)
  local suffix = if starved then 'Starved' else 'Fed';
  local site = 'testHouseWaiting' + suffix;
  {
    skills: [{ id: 'recovery_fixture', name: 'Recovery practice', waitingRecovery: { levelsPerFullRecovery: 1 } }],
    skillProgression: [progression + {
      recoveryConditions: [
        { input: 'calories', curve: [{ at: 0, factor: 0 }, { at: 100, factor: 1 }] },
        { input: 'hydration', curve: [{ at: 0, factor: 0 }, { at: 100, factor: 1 }] },
        { input: 'fatigue', curve: [{ at: 0, factor: 1 }, { at: 100, factor: 1 }] },
      ],
    }],
    items: [item + { id: 'recovery_alarm', name: 'Alarm clock', alarm: true } for item in electronics if item.id == 'broken_clock'],
    body: [base.body[0] + {
      needs+: {
        spawn: { calories: if starved then 0 else 100, hydration: 100, fatigue: 100 },
        drainPerGameHour: { calories: 0.001, hydration: 0.001 },
        healthLossPerGameHour: { starving: 0.001, dehydrated: 0.001 },
      },
      sleepFatigueRecoveryPerGameHour: 100,
      sleepOnset: { minGameMinutes: 0.01, maxGameMinutes: 0.01, fatigueAtMinimum: 100 },
    }],
    layouts: [layout + {
      id: site,
      showroom: layout.showroom + {
        slots: [
          { furniture: 'crate', items: [{ item: 'canned_beans', count: 2, placement: 'surface' }] },
          { furniture: 'bed' },
        ],
      },
    }],
    starts: [kit.fixture + {
      id: 'waiting' + std.asciiLower(suffix), site: site,
      startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
      skills: { recovery_fixture: 0 },
      waitingPractice: [{ skill: 'recovery_fixture', tier: 10, amount: 1000 }],
      kit+: [{ id: 'alarm', item: 'recovery_alarm', destination: { kind: 'pocket', parent: 'hoodie', pocket: 0 } }],
    }],
  }
