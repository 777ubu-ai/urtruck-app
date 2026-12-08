export async function refreshAuthSnapshot({
  generation,
  getToken,
  fetchMe,
  fetchProfile,
  isCurrent,
  onCommit,
}) {
  const token = await getToken();
  if (!token) return null;
  if (isCurrent && !(await isCurrent(generation, token))) return null;

  const me = await fetchMe(token);
  if (isCurrent && !(await isCurrent(generation, token))) return null;
  if (!me || typeof me.verification_level !== 'number') return me;

  const originalRole = me.original_role || me.role || null;
  const activeRole = me.active_role || originalRole;
  const hasRealRole = activeRole && activeRole !== 'guest';
  const profile = hasRealRole ? await fetchProfile(token) : null;
  if (isCurrent && !(await isCurrent(generation, token))) return null;
  onCommit({ generation, token, me, profile, originalRole, activeRole, hasRealRole });
  return me;
}
