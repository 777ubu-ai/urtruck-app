import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, ScrollView, Text, TouchableOpacity, View } from 'react-native';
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
  const selectionSequenceRef = useRef(0);
  const pendingSwitchRef = useRef(false);
  const initialRoleRef = useRef(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    const result = await regAPI.workProfiles();
    if (result?.ok) {
      setState(result);
      initialRoleRef.current = result.active_role || initialRoleRef.current;
    }
    else setError(t('workProfileSwitchError'));
    setLoading(false);
  }, [t]);

  useFocusEffect(useCallback(() => {
    load();
  }, [load]));

  const openMain = (role) => navigation.reset({ index: 0, routes: [{ name: 'Main', params: { role } }] });

  const cancelPending = useCallback(() => {
    selectionSequenceRef.current += 1;
    const hadPendingSwitch = pendingSwitchRef.current;
    pendingSwitchRef.current = false;
    setBusyRole(null);
    if (hadPendingSwitch && initialRoleRef.current) {
      // This newer server request advances the session revision even when the
      // role already matches, fencing any delayed activation from this sheet.
      switchProfile(initialRoleRef.current).catch(() => {});
    }
  }, [switchProfile]);

  const dismiss = useCallback(() => {
    cancelPending();
    navigation.goBack();
  }, [cancelPending, navigation]);

  useEffect(() => navigation.addListener('beforeRemove', () => {
    cancelPending();
  }), [cancelPending, navigation]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') cancelPending();
    });
    return () => subscription.remove();
  }, [cancelPending]);

  const choose = async (role) => {
    if (state?.active_role === role || state?.enabled === false) return;
    const selectionId = ++selectionSequenceRef.current;
    const isCurrentSelection = () => (
      selectionId === selectionSequenceRef.current
      && navigation.isFocused()
    );
    setBusyRole(role);
    setError('');
    try {
      let current = state;
      if (!current?.roles?.[role]?.ready) {
        const configured = await regAPI.setupWorkProfile(role);
        if (!isCurrentSelection()) return;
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
        if (!isCurrentSelection()) return;
        if (!current?.ok || !current.roles?.[role]?.ready) {
          setError(t('workProfileSwitchError'));
          setBusyRole(null);
          return;
        }
        setState(current);
      }

      pendingSwitchRef.current = true;
      const result = await switchProfile(role);
      if (!isCurrentSelection()) return;
      pendingSwitchRef.current = false;
      if (result?.ok && result.active_role === role) {
        openMain(role);
      } else if (result?.error === 'PROFILE_SETUP_REQUIRED') {
        const refreshed = await regAPI.workProfiles();
        if (!isCurrentSelection()) return;
        if (refreshed?.ok) setState(refreshed);
        setError(t('workProfileSwitchError'));
      } else {
        setError(t('workProfileSwitchError'));
        const refreshed = await regAPI.workProfiles();
        if (!isCurrentSelection()) return;
        if (refreshed?.ok) setState(refreshed);
      }
    } catch {
      // AuthContext re-reads the server session after timeout before returning.
      if (!isCurrentSelection()) return;
      setError(t('workProfileSwitchError'));
      load();
    } finally {
      if (selectionId === selectionSequenceRef.current) {
        pendingSwitchRef.current = false;
        setBusyRole(null);
      }
    }
  };

  const roles = [
    { key: 'driver', title: t('workProfileDriver'), description: t('workProfileDriverDesc'), icon: 'truck' },
    { key: 'client', title: t('workProfileShipper'), description: t('workProfileShipperDesc'), icon: 'package' },
  ];

  return (
    <SafeAreaView style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(9, 17, 13, 0.48)' }} edges={['top', 'bottom']} testID="work-profile-switch-screen">
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('cancel')} onPress={dismiss} style={{ flex: 1 }} testID="work-profile-backdrop" />
      <View style={{ maxHeight: '82%', borderTopLeftRadius: 26, borderTopRightRadius: 26, backgroundColor: driverColors.bg, paddingTop: 10, paddingBottom: 12 }}>
        <View style={{ width: 38, height: 4, borderRadius: 2, alignSelf: 'center', backgroundColor: driverColors.border, marginBottom: 8 }} />
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 10 }}>
          <Text style={{ color: driverColors.text, fontSize: 20, fontWeight: '800', flex: 1 }}>{t('switchProfile')}</Text>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('cancel')} onPress={dismiss} style={{ padding: 8 }} testID="work-profile-cancel">
            <Feather name="x" size={22} color={driverColors.textMuted} />
          </TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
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
          const action = active ? t('workProfileActive') : state.enabled === false ? t('workProfileDisabled') : ready ? t('workProfileOpen') : t('workProfileSetup');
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
                accessibilityState={{ selected: active, disabled: active || state.enabled === false, busy: busyRole === item.key }}
                disabled={active || state.enabled === false}
                onPress={() => choose(item.key)}
                style={{ minHeight: 48, borderRadius: 12, borderWidth: active ? 0 : 1, borderColor: active ? activeColor : driverColors.border, backgroundColor: active ? activeColor : 'transparent', alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 }}
                testID={`work-profile-select-${item.key}`}
              >
                {busyRole === item.key ? <ActivityIndicator color={active ? '#FFFFFF' : activeColor} /> : <><Text style={{ color: active ? '#FFFFFF' : state.enabled === false ? driverColors.textMuted : activeColor, fontWeight: '800' }}>{action}</Text>{active ? <Feather name="check" size={18} color="#FFFFFF" /> : null}</>}
              </TouchableOpacity>
            </View>
          );
        }) : null}
        </ScrollView>
        <TouchableOpacity accessibilityRole="button" onPress={dismiss} style={{ minHeight: 48, marginHorizontal: 16, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: isDark ? driverColors.surface : '#EAF0EC' }} testID="work-profile-cancel-button">
          <Text style={{ color: driverColors.text, fontWeight: '700' }}>{t('cancel')}</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}
