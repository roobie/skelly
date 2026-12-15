export const memberKeysMatch = (members: readonly string[], keys: readonly string[]): boolean => {
  const keySet = new Set(keys);
  return (
    Array.isArray(members) &&
    new Set(members).size === members.length &&
    keySet.size === keys.length &&
    members.length === keys.length &&
    members.every((id) => typeof id === 'string' && id.length > 0 && keySet.has(id))
  );
};
