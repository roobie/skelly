import policy from './persistent-attempt-policy.json' with { type: 'json' };

export const persistent = policy;
export const practice = { ...policy, persist: false };
export const run = { ...practice, resumeStored: false, exportFormat: 'attempt' } as const;
