import { useRef } from 'react';
import { vehicleAPI } from '../utils/vehicleAPI';
import { useMountedRef } from './useMountedRef';
import { useToast } from '../components/Toast';
import { useI18n } from '../utils/useI18n';

export function usePublishRoute(navigation, role) {
  const mounted = useMountedRef();
  /** @type {{toast: (message: string, type: "error") => void}} */
  const { toast } = useToast();
  const { t } = useI18n();
  const publishingRouteRef = useRef(false);
  const onPublishRoute = async () => {
    if (publishingRouteRef.current || !navigation.isFocused()) return;
    const origin = navigation.getState().index;
    const current = () => mounted.current && navigation.isFocused() && navigation.getState().index === origin;
    publishingRouteRef.current = true;
    try {
      const result = await vehicleAPI.list();
      if (!current()) return;
      // Failed authentication/network requests are not an empty garage.
      if (!result?.ok || !Array.isArray(result.vehicles)) {
        toast(result?.detail || t('network_error'), 'error');
        return;
      }
      const vehicles = result.vehicles;
      // Listing a route must not force a second vehicle registration.
      // The create-trip API still enforces identity/publication eligibility.
      if (vehicles.length === 0) navigation.navigate('CreateTrip', { role });
      else if (vehicles.length === 1) navigation.navigate('CreateTrip', { role, vehicle: vehicles[0], vehicleId: vehicles[0].id });
      else navigation.navigate('VehicleChooser', { role, origin: 'CreateTrip' });
    } catch {
      if (current()) toast(t('network_error'), 'error');
    } finally {
      publishingRouteRef.current = false;
    }
  };

  return onPublishRoute;
}
