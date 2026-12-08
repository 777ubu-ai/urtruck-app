import React from 'react';
import { useAuth } from '../../utils/AuthContext';
import { dealWorkspaceIdentity } from '../../utils/dealWorkspaceIdentity';

import DealLocationPermissionGate from './DealLocationPermissionGate';
import DealWorkspaceScreenV2 from '../../screens/DealWorkspaceScreenV2';

// Canonical route-level host for every accepted-deal workspace entry point.
// Keep DealWorkspaceScreenV2 focused on the workspace itself; every navigation
// route must render it through this component so Start trip can never miss the
// prominent location disclosure/permission coordinator.
export default function DealWorkspaceRoute(props) {
  const { session } = useAuth();
  const scope = JSON.stringify([dealWorkspaceIdentity(props?.route?.params), session?.user?.id || null]);
  const [confirmed, setConfirmed] = React.useState(null);
  const reportParticipantRole = React.useCallback((role) => {
    setConfirmed((previous) => previous?.scope === scope && previous.role === role ? previous : { scope, role });
  }, [scope]);

  return (
    <DealLocationPermissionGate key={scope} role={confirmed?.scope === scope ? (confirmed.role || 'client') : 'client'}>
      <DealWorkspaceScreenV2 {...props} reportParticipantRole={reportParticipantRole} />
    </DealLocationPermissionGate>
  );
}
