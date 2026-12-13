export const between = (novice: number, expert: number, halfLifeLevels: number) => ({
  expert: expert / novice,
  halfLifeLevels,
});
