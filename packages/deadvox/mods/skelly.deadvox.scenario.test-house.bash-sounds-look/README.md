---
read_if:
  - you check resisted and damaging bash sounds by eye
  - you change material bash sounds or this fixture
  - you compare resisted-blow listening levels
---

# Bash sounds look

These starts let a listener choose the resisted-blow level without changing what zombies hear. Keep the same headphone, master and world volumes between runs; begin with the plain start and work upward:

- [Plain level](/?start-mod=skelly.deadvox.scenario.test-house.bash-sounds-look#{debug:true})
- [Resisted blow +10 dB](/?start-mod=skelly.deadvox.scenario.test-house.bash-sounds-10db-look#{debug:true})
- [Resisted blow +20 dB](/?start-mod=skelly.deadvox.scenario.test-house.bash-sounds-20db-look#{debug:true})
- [Resisted blow +28 dB — near the matched-position footstep peak](/?start-mod=skelly.deadvox.scenario.test-house.bash-sounds-28db-look#{debug:true})

1. Start a fresh run and stay at spawn. Listen for footsteps first, then the shambler's repeated resisted blows against the plank barricade. The first blow takes about 15 simulated seconds with the link's default seed. Leave play running; do not pause or open a menu while waiting.
2. Compare the thuds with those footsteps. Can the repeated blows be heard clearly without overwhelming nearby sounds?
3. Approach the posts with the held hammer. Strike the left post for a player resisted blow, then the right post for a damaging crash. Compare their balance; only the resisted sound changes between starts.
4. Open the next link and repeat without changing volume settings. Choose the balance by ear, not the level label.

The level twins and `level.libsonnet` are removable listening scaffolding, not approved tuning. Remove them and their links after the listening choice; keep no gameplay dependency on them. The plain start retains the original recipe. The shared geometry stays unchanged so every run compares the same barricade contact.
