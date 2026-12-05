import React from 'react';
import { dealWorkspaceIdentity } from '../utils/dealWorkspaceIdentity';
import { ActivityIndicator, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import DealWorkspaceRoute from '../components/deal/DealWorkspaceRoute';
import { chatAPI } from '../utils/chatAPI';
import { getDealCounterpartyProfile, compactCounterpartyName } from '../utils/dealCounterpartyAPI';
import { useV1Colors } from '../theme/designV1';
import { useAuth } from '../utils/AuthContext';

// Accepted deal rooms use the canonical gated workspace route. The legacy
// messenger (src/screens/ChatScreen.js) was deleted in Commit 8 as dead code:
// every entry through this screen converges on DealWorkspaceRoute, and a
// partner/profile entry must never create or expose a pre-deal chat.
export default function ChatScreenV2(props) {
  const { session } = useAuth();
  return <ResolvedChatScreen key={JSON.stringify([dealWorkspaceIdentity(props?.route?.params), session?.user?.id || null])} {...props} />;
}

function ResolvedChatScreen(props) {
  const { route, navigation } = props;
  const params = route?.params || {};
  const colors = useV1Colors();
  const [resolvedDealId, setResolvedDealId] = React.useState(params.dealId || null);
  const [resolvedPartner, setResolvedPartner] = React.useState(params.partner || null);
  const [checked, setChecked] = React.useState(Boolean(params.dealId && (params.partner || params.roomId)));
  const [blockedPartnerEntry, setBlockedPartnerEntry] = React.useState(false);

  React.useEffect(() => {
    if (!params.dealId || !params.roomId) return;
    // Border context already supplies the canonical deal and room IDs. Avoid
    // waiting for /rooms before opening the selected deal; the workspace loads
    // authoritative deal/participant data through its own scoped endpoints.
    setResolvedDealId(params.dealId);
    setResolvedPartner(params.partner || null);
    setBlockedPartnerEntry(false);
    setChecked(true);
  }, [params.dealId, params.roomId, params.partner]);

  React.useEffect(() => {
    const roomId = params.roomId;
    const partnerId = params.partner?.id || null;

    if (params.dealId && roomId) return undefined;

    // A direct route with an explicit deal is already canonical. A route with
    // neither a room nor a concrete partner is a support/general conversation
    // and falls through to the canonical workspace below.
    if (!roomId && !partnerId) {
      setResolvedDealId(params.dealId || null);
      setResolvedPartner(params.partner || null);
      setBlockedPartnerEntry(false);
      setChecked(true);
      return undefined;
    }

    let cancelled = false;
    (async () => {
      try {
        const data = await chatAPI.rooms();
        if (cancelled) return;
        const rooms = Array.isArray(data?.rooms) ? data.rooms : [];

        // DriverDetail historically opened Chat with { partner } only. That
        // bypassed room/deal resolution and always fell through to the old
        // messenger even when this driver was already the accepted carrier.
        // Resolve a deal-linked room by partner id so every accepted-deal
        // entry point converges on DealWorkspaceRoute.
        const room = roomId
          ? rooms.find((item) => String(item.id) === String(roomId))
          : rooms.find((item) => item.deal_id && String(item.partner_id) === String(partnerId));

        const nextDealId = params.dealId || room?.deal_id || null;
        let nextPartner = params.partner || null;
        if (room?.partner_id) {
          const profile = await getDealCounterpartyProfile(room.partner_id).catch(() => null);
          if (cancelled) return;
          nextPartner = {
            ...(nextPartner || {}),
            id: room.partner_id,
            role: room.partner_role || profile?.role || nextPartner?.role || null,
            name: compactCounterpartyName(profile, room.partner_name || nextPartner?.name || ''),
            profile,
          };
        }

        // Profile/contact is not a support chat. If there is no deal-linked
        // room, fail closed and return the user to Deals instead of exposing
        // the legacy pre-deal messenger. This matches the product rule that
        // chat exists only after an accepted offer.
        const partnerOnlyWithoutDeal = Boolean(partnerId && !roomId && !nextDealId);
        setBlockedPartnerEntry(partnerOnlyWithoutDeal);
        setResolvedDealId(nextDealId);
        setResolvedPartner(nextPartner);
      } catch {
        if (!cancelled) {
          // Fail closed for partner-only entry if the room list cannot be
          // checked; never open an unverified chat after a network failure.
          setBlockedPartnerEntry(Boolean(partnerId && !roomId && !params.dealId));
          setResolvedDealId(params.dealId || null);
          setResolvedPartner(params.partner || null);
        }
      } finally {
        if (!cancelled) setChecked(true);
      }
    })();
    return () => { cancelled = true; };
  }, [params.dealId, params.roomId, params.partner, params.partner?.id]);

  React.useEffect(() => {
    if (!blockedPartnerEntry) return;
    navigation.navigate('Deals', { role: params.role });
  }, [blockedPartnerEntry, navigation, params.role]);

  if (!checked || blockedPartnerEntry) {
    return (
      <SafeAreaView style={[s.loading, { backgroundColor: colors.bg }]} edges={['top']}>
        <ActivityIndicator color="#168759" />
      </SafeAreaView>
    );
  }

  if (resolvedDealId) {
    const nextRoute = {
      ...route,
      params: {
        ...params,
        dealId: resolvedDealId,
        partner: resolvedPartner || params.partner || null,
      },
    };
    return <DealWorkspaceRoute {...props} route={nextRoute} />;
  }

  return <DealWorkspaceRoute {...props} route={{
    ...route,
    params: {
      ...params,
      dealId: resolvedDealId || null,
      partner: resolvedPartner || params.partner || null,
    },
  }} />;
}

const s = StyleSheet.create({
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
