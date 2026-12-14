---
read_if:
  - you judge whether a guard tower's height helps against Holdout's enemies
  - you change the tower encounter fixture or the tower template it borrows from the towers look
---

# Holdout tower encounter

Open `/?start-mod=skelly.deadvox.scenario.holdout.tower-encounter#{debug:true,seed:73}` and press Play.

You start at the foot of one guard tower on bare, treeless flat ground, facing its ladder, holding a shotgun with
80 shells. Mixed waves arrive from the four sides, then keep coming for about three game hours, around twenty real
minutes. They use Holdout's roster and prices with every kind unlocked, so leapers, acid zombies and brutes come too.
See `encounter.content.ts`.

Check, in order:

1. Climb: grab the ladder, open the hatch and reach the deck as the first wave closes in.
2. Height: whether the deck sits out of a leaper's pounce and what acid zombies do from below.
3. Fighting from the deck against the same opening wave you fight on the ground.

To repeat, reload the link. The same seed gives the same waves, sides and timing, so fight the first wave on the
ground in one run and from the deck in the next. Dying also means reloading the link.

The fixture reuses the tower template of the towers look and the waves of the waves look, so those looks stay the
one source of the silhouette and the mix. The fence, floodlight supply and damaged supports are not in play: the
check is the tower against enemies, not Holdout's site.
