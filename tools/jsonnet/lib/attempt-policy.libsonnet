// The persistent policy is shared with TypeScript layouts, which cannot import a Jsonnet library.
local persistent = import '../../content/lib/persistent-attempt-policy.json';
{
  persistent: persistent,
  practice: persistent + { persist: false },
  run: persistent + { resumeStored: false, persist: false, exportFormat: 'attempt' },
}
