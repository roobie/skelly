import home from '../skelly.deadvox.scenario.powered-home-look/starts.content.ts';

// A start mod supplies one start, so the evening check of the same yard is a pack of its own.
export default { ...home, starts: home.starts.map((start) => ({ ...start, startTimeGameTimeOfDay: '18:15' })) };
