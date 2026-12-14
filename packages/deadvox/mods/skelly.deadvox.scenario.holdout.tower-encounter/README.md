---
read_if:
  - you judge whether a guard tower's height helps against Holdout's enemies
  - you change the tower encounter fixture or the tower template it borrows from the towers look
---

# Holdout tower encounter

Open `/?start-mod=skelly.deadvox.scenario.holdout.tower-encounter#{debug:true,seed:73}` and press Play.

You start at the foot of one guard tower on bare flat ground, holding a shotgun with spare shells. Mixed waves
arrive from the four sides within a minute, then keep coming. They use Holdout's roster and prices with every kind
unlocked, so leapers, acid zombies and brutes come too. See `encounter.content.ts`.

Check, in order:

1. Climb: grab the ladder, open the hatch and reach the deck as the first wave closes in.
2. Height: whether the deck sits out of a leaper's pounce and what acid zombies do from below.
3. Fighting from the deck against the same wave you fight on the ground.

The fixture reuses the tower template of the towers look and the waves of the waves look, so those looks stay the
one source of the silhouette and the mix. The land is flat and the fence, floodlight supply and damaged supports are
not in play: the check is the tower against enemies, not Holdout's site.
