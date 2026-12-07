import React, { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import Feather from '@expo/vector-icons/Feather';
import { useAuth } from '../utils/AuthContext';
import { regAPI } from '../utils/registration';
import { useI18n } from '../utils/useI18n';
import { useTheme } from '../utils/ThemeContext';
import { useV1Colors, useShipperCeramicColors } from '../theme/designV1';

export default function WorkProfileSwitchScreen({ navigation }) {
  const { switchProfile } = useAuth();
  const { t } = useI18n();
  const { isDark } = useTheme();
  const driverColors = useV1Colors();
  const shipperColors = useShipperCeramicColors();
  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyRole, setBusyRole] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    const result = await regAPI.workProfiles();
    if (result?.ok) setState(result);
    else setError(t('workProfileSwitchError'));
    setLoading(false);
  }, [t]);

  useFocusEffect(useCallback(() => {
    load();
  }, [load]));

  const openMain = (role) => navigation.reset({ index: 0, routes: [{ name: 'Main', params: { role } }] });

  const choose = async (role) => {
    if (busyRole || state?.active_role === role) return;
    setBusyRole(role);
    setError('');
    try {
      let current = state;
      if (!current?.roles?.[role]?.ready) {
        const configured = await regAPI.setupWorkProfile(role);
        if (!configured?.ok) {
          const fields = configured?.detail?.fields || configured?.fields || [];
          if (fields.includes('vehicle')) {
            setBusyRole(null);
            navigation.navigate('VehicleSetupCountry', {
              role: 'driver', origin: 'Profile', returnToProfileSwitch: true,
            });
            return;
          }
          if (fields.includes('name') || fields.includes('phone')) {
            navigation.navigate('EditProfile', { role, returnToProfileSwitch: true });
          } else {
            setError(t('workProfileSwitchError'));
          }
          setBusyRole(null);
          return;
        }
        current = await regAPI.workProfiles();
        if (!current?.ok || !current.roles?.[role]?.ready) {
          setError(t('workProfileSwitchError'));
          setBusyRole(null);
          return;
        }
        setState(current);
      }

      const result = await switchProfile(role);
      if (result?.ok && result.active_role === role) {
        openMain(role);
      } else if (result?.error === 'PROFILE_SETUP_REQUIRED') {
        const refreshed = await regAPI.workProfiles();
        if (refreshed?.ok) setState(refreshed);
        setError(t('workProfileSwitchError'));
      } else {
        setError(t('workProfileSwitchError'));
        const refreshed = await regAPI.workProfiles();
        if (refreshed?.ok) setState(refreshed);
      }
    } catch {
      // AuthContext re-reads the server session after timeout before returning.
      setError(t('workProfileSwitchError'));
      load();
    } finally {
      setBusyRole(null);
    }
  };

  const roles = [
    { key: 'driver', title: t('workProfileDriver'), description: t('workProfileDriverDesc'), icon: 'truck' },
    { key: 'client', title: t('workProfileShipper'), description: t('workProfileShipperDesc'), icon: 'package' },
  ];

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: driverColors.bg }} edges={['top', 'bottom']} testID="work-profile-switch-screen">
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, paddingVertical: 12 }}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('back')} onPress={() => navigation.goBack()} style={{ padding: 10 }} testID="work-profile-back">
          <Feather name="arrow-left" size={22} color={driverColors.text} />
        </TouchableOpacity>
        <Text style={{ color: driverColors.text, fontSize: 20, fontWeight: '800', marginLeft: 8 }}>{t('switchProfile')}</Text>
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 30, gap: 14 }}>
        {loading ? <ActivityIndicator size="large" color={driverColors.active} style={{ marginTop: 48 }} testID="work-profile-loading" /> : null}
        {!loading && error ? (
          <View style={{ backgroundColor: driverColors.surface, borderColor: driverColors.border, borderWidth: 1, borderRadius: 16, padding: 16, gap: 12 }}>
            <Text accessibilityRole="alert" style={{ color: driverColors.text }}>{error}</Text>
            <TouchableOpacity accessibilityRole="button" onPress={load} style={{ padding: 12, borderRadius: 10, borderWidth: 1, borderColor: driverColors.active }} testID="work-profile-retry">
              <Text style={{ color: driverColors.active, fontWeight: '700', textAlign: 'center' }}>{t('verification_retry')}</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        {!loading && state ? roles.map((item) => {
          const active = state.active_role === item.key;
          const ready = !!state.roles?.[item.key]?.ready;
          const activeColor = item.key === 'driver' ? '#168759' : shipperColors.active;
          const bg = isDark ? driverColors.surface : '#FFFFFF';
          const action = active ? t('workProfileActive') : ready ? t('workProfileOpen') : t('workProfileSetup');
          return (
            <View key={item.key} style={{ backgroundColor: bg, borderColor: active ? activeColor : driverColors.border, borderWidth: active ? 2 : 1, borderRadius: 18, padding: 18, gap: 14 }} testID={`work-profile-card-${item.key}`}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <View style={{ width: 48, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: `${activeColor}18` }}>
                  <Feather name={item.icon} size={23} color={activeColor} />
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={{ fontSize: 17, fontWeight: '800', color: driverColors.text }}>{item.title}</Text>
                  <Text style={{ fontSize: 14, lineHeight: 19, color: driverColors.textMuted }}>{item.description}</Text>
                </View>
              </View>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityState={{ selected: active, disabled: !!busyRole || active, busy: busyRole === item.key }}
                disabled={!!busyRole || active}
                onPress={() => choose(item.key)}
                style={{ minHeight: 48, borderRadius: 12, borderWidth: active ? 0 : 1, borderColor: activeColor, backgroundColor: active ? activeColor : 'transparent', alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 }}
                testID={`work-profile-select-${item.key}`}
              >
                {busyRole === item.key ? <ActivityIndicator color={active ? '#FFFFFF' : activeColor} /> : <Text style={{ color: active ? '#FFFFFF' : activeColor, fontWeight: '800' }}>{action}</Text>}
              </TouchableOpacity>
            </View>
          );
        }) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
