export async function activateWorkProfileWithReconciliation({
  target,
  token,
  initialState,
  isCurrent,
  readProfiles,
  activate,
  commit,
  maxAttempts = 4,
}) {
  if (!initialState?.ok) {
    return { ...initialState, ok: false, error: initialState?.error || initialState?.detail?.error || 'PROFILE_STATE_UNAVAILABLE' };
  }
  if (initialState.enabled === false) return { ok: false, error: 'WORK_PROFILES_DISABLED' };
  if (!initialState.roles?.[target]?.ready) {
    return { ok: false, error: 'PROFILE_SETUP_REQUIRED', role: target };
  }

  let current = initialState;
  try {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const result = await activate(target, token, current.revision ?? 0);
      if (!isCurrent()) return { ok: false, error: 'PROFILE_SWITCH_SUPERSEDED' };
      if (result?.ok && result.active_role === target) {
        commit(target, result.original_role || current.original_role);
        return result;
      }

      const retryable = result?.detail?.error !== 'WORK_PROFILES_DISABLED'
        && (result?.status === 409
        || result?.error === 'TIMEOUT'
        || result?.error === 'NETWORK_ERROR'
        || result?.status >= 500);
      if (!retryable) return result || { ok: false, error: 'PROFILE_SWITCH_NOT_CONFIRMED' };

      // A client timeout does not cancel a server transaction. Re-read the
      // authoritative role and revision, then retry the latest current intent.
      const confirmed = await readProfiles(token);
      if (!isCurrent()) return { ok: false, error: 'PROFILE_SWITCH_SUPERSEDED' };
      if (!confirmed?.ok) {
        return { ...confirmed, ok: false, error: confirmed?.error || confirmed?.detail?.error || 'PROFILE_STATE_UNAVAILABLE' };
      }
      if (confirmed.enabled === false) return { ok: false, error: 'WORK_PROFILES_DISABLED' };
      if (!confirmed.roles?.[target]?.ready) {
        return { ok: false, error: 'PROFILE_SETUP_REQUIRED', role: target };
      }
      if (confirmed.active_role === target) {
        commit(target, confirmed.original_role || current.original_role);
        return {
          ok: true,
          active_role: target,
          original_role: confirmed.original_role,
          revision: confirmed.revision,
          reconciled: true,
        };
      }
      current = confirmed;
    }
  } catch {
    const confirmed = await readProfiles(token);
    if (!isCurrent()) return { ok: false, error: 'PROFILE_SWITCH_SUPERSEDED' };
    if (confirmed?.ok && confirmed.active_role === target) {
      commit(target, confirmed.original_role || current.original_role);
      return { ok: true, active_role: target, original_role: confirmed.original_role, reconciled: true };
    }
    return { ok: false, error: 'PROFILE_SWITCH_NOT_CONFIRMED' };
  }
  return { ok: false, error: 'PROFILE_SWITCH_NOT_CONFIRMED' };
}
