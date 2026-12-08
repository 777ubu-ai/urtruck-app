export function workProfileFailure(result, stage = 'switch') {
  const status = result?.status;
  const code = result?.error || result?.detail?.error;
  if (status === 401 || code === 'AUTH_REQUIRED') {
    return { message: 'session_expired', action: 'close' };
  }
  if (result?.enabled === false || code === 'WORK_PROFILES_DISABLED') {
    return { message: 'workProfileDisabled', action: 'close' };
  }
  if (status === 404 || status === 405 || status === 501) {
    return { message: 'workProfileIncompatible', action: 'close' };
  }
  if (status === 0 || code === 'TIMEOUT' || code === 'NETWORK_ERROR') {
    return { message: 'no_connection', action: 'retry' };
  }
  if (status >= 500) {
    return { message: 'workProfileServerError', action: 'retry' };
  }
  if (code === 'PROFILE_SETUP_REQUIRED') {
    return { message: 'workProfileSetup', action: 'retry' };
  }
  return { message: stage === 'load' ? 'workProfileLoadError' : 'workProfileSwitchError', action: 'retry' };
}
