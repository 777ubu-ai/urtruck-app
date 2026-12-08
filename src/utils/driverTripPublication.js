export function canPublishDriverTrip(profile) {
  if (!profile || profile.status === 'rejected') return false;
  const activeRole = profile.active_role || profile.role;
  if (activeRole !== 'driver') return false;

  const originalRole = profile.original_role || profile.role;
  if (originalRole !== 'driver') {
    return profile.work_profiles_enabled === true
      && profile.profiles?.driver?.ready === true && Number(profile.verification_level) >= 1;
  }

  return Boolean(profile.basic_onboarding_completed
    || profile.status === 'approved' || Number(profile.verification_level) >= 3);
}
