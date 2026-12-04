// The player's stances, kept free of imports so plain-node save tooling can load them.

export const PLAYER_STANCES = ['standing', 'crouching', 'prone'] as const;
export type PlayerStance = (typeof PLAYER_STANCES)[number];
/** Which stance key was pressed; `packages/deadvox/DESIGN.md`, "Crouching and lying prone". */

export type StanceToggle = 'crouch' | 'prone';
/** The stance a key press asks for: crouch toggles standing, prone toggles a crouch, and either rises from prone. */

export const nextStance = (stance: PlayerStance, toggle: StanceToggle | undefined): PlayerStance => {
  if (toggle === undefined) {
    return stance;
  }
  if (stance === 'prone') {
    return 'crouching';
  }
  if (toggle === 'prone') {
    return 'prone';
  }
  return stance === 'crouching' ? 'standing' : 'crouching';
};
