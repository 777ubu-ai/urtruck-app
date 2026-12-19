import { localizeUiText, withAdditionalLanguageTree } from '../utils/additionalLocales.js';
import { sessionRole } from '../utils/publicationSession';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, Alert, Platform, Image, Modal, TextInput, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import Feather from '@expo/vector-icons/Feather';
import { getLanguage } from '../utils/i18n';
import { useI18n } from '../utils/useI18n';
import { useTheme } from '../utils/ThemeContext';
import { useV1Colors, useShipperCeramicColors } from '../theme/designV1';
import { useAuth } from '../utils/AuthContext';
import { getProfile, saveProfile } from '../utils/store';
import { storage } from '../utils/storage';
import { regAPI } from '../utils/registration';
import { driverTier, countCompletedTrips, isDocsConfirmed } from '../utils/security';
import { marketAPI } from '../utils/marketAPI';
import GradientText from '../components/GradientText';
import HelpButton from '../components/HelpButton';
import { API_BASE } from '../config/env';
import { IS_BETA } from '../config/supabase';
import AppConfirmModal from '../components/ui/AppConfirmModal';
import Button from '../components/ui/v1/Button';
import LanguageSwitcher from '../components/LanguageSwitcher';
import { localizePlace } from '../utils/places';
import { appVersionLabel } from '../utils/appVersionLabel';
import { getVehicleCopy } from '../utils/vehicleSetupCopy';
import { getExpenseCopy } from '../utils/expenseCopy';

const QA_HOOK_ALLOWED = (() => {
  if (typeof __DEV__ === 'undefined' || !__DEV__) return false;
  try {
    const Constants = require('expo-constants').default;
    return Constants?.appOwnership !== 'standalone';
  } catch {
    return false;
  }
})();

// Product decision 2026-09-25: the completed basic registration is the only
// mandatory driver onboarding. The separate 4-step PRO verification remains
// implemented for future use, but is hidden from the normal profile journey.
const ADVANCED_VERIFICATION_VISIBLE = false;

const APP_VERSION_LABEL = (() => {
  try {
    const Constants = require('expo-constants').default;
    const Application = require('expo-application');
    return appVersionLabel(Application, Constants?.expoConfig, Platform.OS, process.env.EXPO_PUBLIC_BUILD_COMMIT);
  } catch {
    return '—';
  }
})();

const PROFILE_SWITCH_COPY = withAdditionalLanguageTree({
  RU: { switch: 'Сменить профиль', createTitle: 'Создать второй профиль', confirmSwitch: 'Переключиться на другой профиль?', name: 'Имя профиля', code: 'Код подтверждения', sendCode: 'Отправить код', create: 'Создать и переключить', cancel: 'Отмена', codeSent: 'Код отправлен на подтверждённый способ входа.', codeLabel: 'Код', genericError: 'Не удалось выполнить действие. Проверьте соединение и повторите попытку.', nameRequired: 'Введите имя длиной не менее двух символов.' },
  EN: { switch: 'Switch profile', createTitle: 'Create a second profile', confirmSwitch: 'Switch to the other profile?', name: 'Profile name', code: 'Verification code', sendCode: 'Send code', create: 'Create and switch', cancel: 'Cancel', codeSent: 'A code was sent to your verified sign-in method.', codeLabel: 'Code', genericError: 'Could not complete the action. Check your connection and try again.', nameRequired: 'Enter a name with at least two characters.' },
  KK: { switch: 'Профильді ауыстыру', createTitle: 'Екінші профиль жасау', confirmSwitch: 'Басқа профильге ауысасыз ба?', name: 'Профиль атауы', code: 'Растау коды', sendCode: 'Код жіберу', create: 'Жасау және ауысу', cancel: 'Болдырмау', codeSent: 'Код расталған кіру арнасына жіберілді.', codeLabel: 'Код', genericError: 'Әрекетті орындау мүмкін болмады. Байланысты тексеріп, қайталап көріңіз.', nameRequired: 'Кемінде екі таңбадан тұратын атауды енгізіңіз.' },
  ZH: { switch: '切换个人资料', createTitle: '创建第二个个人资料', confirmSwitch: '切换到另一个个人资料吗？', name: '个人资料名称', code: '验证码', sendCode: '发送验证码', create: '创建并切换', cancel: '取消', codeSent: '验证码已发送到已验证的登录方式。', codeLabel: '验证码', genericError: '操作失败。请检查网络后重试。', nameRequired: '请输入至少两个字符的名称。' },
});

export default function ProfileScreen({ navigation, route }) {
  const { session, signOut, verificationLevel, switchProfile } = useAuth();
  const role = sessionRole(session, route.params?.role);
  const isDriver = role === 'driver';
  const baseV1 = useV1Colors();
  const shipper = useShipperCeramicColors();
  const accent = isDriver ? '#168759' : shipper.active;
  const onAccent = '#0C0A09';
  const { isDark, toggleTheme } = useTheme();
  const v1 = isDriver ? baseV1 : shipper;
  const theme = {
    ...v1,
    card: v1.surface,
    textSecondary: v1.textMuted,
  };
  const { t, lang: uiLang } = useI18n();
  const expenseCopy = getExpenseCopy(uiLang);
  const tonUnit = uiLang === 'ZH' ? localizeUiText('吨', uiLang) : uiLang === 'EN' ? localizeUiText('t', uiLang) : localizeUiText('т', uiLang);
  const cubicMeterUnit = uiLang === 'ZH' ? localizeUiText('立方米', uiLang) : localizeUiText('м³', uiLang);

  const [profile, setProfile] = useState(getProfile(session?.user?.id) || {});
  const [profileOwnerId, setProfileOwnerId] = useState(session?.user?.id);
  const profileRequestRef = useRef(0);
  const visibleProfile = profileOwnerId === session?.user?.id
    ? profile
    : (getProfile(session?.user?.id) || {});
  const [roleProfiles, setRoleProfiles] = useState([]);
  const [roleProfilesAvailable, setRoleProfilesAvailable] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [profileCode, setProfileCode] = useState('');
  const [profileChallenge, setProfileChallenge] = useState(null);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileActionError, setProfileActionError] = useState('');
  const [confirmDialog, setConfirmDialog] = useState(null);
  const askConfirm = useCallback((title, message = '', confirmLabel = t('confirm')) => new Promise((resolve) => {
    setConfirmDialog({ title, message, confirmLabel, resolve });
  }), [t]);
  const settleConfirm = useCallback((answer) => {
    const resolve = confirmDialog?.resolve;
    setConfirmDialog(null);
    resolve?.(answer);
  }, [confirmDialog]);

  const fetchProfile = useCallback(async () => {
    const requestId = ++profileRequestRef.current;
    const requestedProfileId = session?.user?.id;
    const isCurrent = () => requestId === profileRequestRef.current;
    try {
      const token = await storage.get('ur_reg_token');
      if (!token || !isCurrent()) return;
      const r = await fetch(`${API_BASE}/users/me`, { headers: { 'Authorization': `Bearer ${token}` } });
      if (!isCurrent()) return;
      let st = null;
      try { st = await regAPI.status(); } catch {}
      let completedTrips = 0;
      try { const dash = await marketAPI.myDashboard(); completedTrips = countCompletedTrips(dash?.my_deals); } catch {}
      if (!isCurrent()) return;
      if (r.ok) {
        const d = await r.json();
        const profilesResult = await regAPI.roleProfiles();
        if (!isCurrent()) return;
        setRoleProfilesAvailable(profilesResult.ok);
        if (profilesResult.ok) setRoleProfiles(profilesResult.profiles);
        setProfile(prev => {
          const updated = {
            ...(prev || {}),
            display_name: d.name || prev?.display_name,
            full_name: d.name || prev?.full_name,
            city: d.city || st?.city || prev?.city,
            bio: d.about || prev?.bio,
            ...(st?.vehicle_type ? { truckType: st.vehicle_type } : {}),
            ...(st?.capacity_tons != null ? { capacity_tons: st.capacity_tons } : {}),
            ...(st?.volume_m3 != null ? { available_m3: st.volume_m3 } : {}),
            ...(st?.security_score != null ? { driver_score: st.security_score } : {}),
            ...(st?.status ? { reg_status: st.status } : {}),
            ...(st?.verification_level != null ? { verification_level: st.verification_level } : {}),
            ...(st?.rating != null ? { rating: Number(st.rating) } : {}),
            doc_confirmed: isDocsConfirmed(st),
            completed_trips: completedTrips,
            is_verified: isDocsConfirmed(st) || prev?.is_verified || false,
            ...(d.legal_form ? { legal_form: d.legal_form } : {}),
            ...(d.china_experience_years != null ? { china_experience_years: d.china_experience_years } : {}),
            ...(Array.isArray(d.favorite_borders) && d.favorite_borders.length ? { favorite_borders: d.favorite_borders } : {}),
            ...(d.emergency_contact ? { emergency_contact: d.emergency_contact } : {}),
            ...(d.passport_intl_url ? { passport_intl_url: d.passport_intl_url } : {}),
            ...(d.tir_book_url ? { tir_book_url: d.tir_book_url } : {}),
            ...(d.cmr_insurance_url ? { cmr_insurance_url: d.cmr_insurance_url } : {}),
          };
          if (requestedProfileId && isCurrent()) saveProfile(requestedProfileId, updated);
          return updated;
        });
      }
    } catch {}
  }, [session?.user?.id]);

  useEffect(() => {
    profileRequestRef.current += 1;
    const profileId = session?.user?.id;
    setProfileOwnerId(profileId);
    setProfile(getProfile(profileId) || {});
    setRoleProfiles([]);
    setRoleProfilesAvailable(false);
  }, [session?.user?.id]);

  useFocusEffect(useCallback(() => {
    fetchProfile();
  }, [fetchProfile]));
  // Владелец 09.10.2026: push приходит, но событие невозможно найти внутри.
  // Доступ к существующей ленте через меню; открытие Profile не читает
  // уведомления и не добавляет второй счётчик чатов.
  const menuItems = [
    ...(session?.user?.id ? [
      { icon: 'inbox', label: t('menu_notifications'), screen: 'Notifications', testID: 'profile-notifications' },
      { icon: 'sliders', label: `${t('push_title')}: ${t('push_categories')}`, screen: 'PushFilter', testID: 'profile-notification-settings' },
    ] : []),
    ...(isDriver ? [
      { icon: 'truck', label: getVehicleCopy(uiLang).myVehicles, screen: 'VehicleChooser', params: { origin: 'Profile' }, testID: 'profile-my-vehicles' },
      ...(ADVANCED_VERIFICATION_VISIBLE ? [
        { icon: 'shield', label: t('security_my_status'), sub: t('my_status_subtitle'), screen: 'Security', testID: 'profile-my-status' },
      ] : []),
    ] : []),
    { icon: 'star', label: t('myReviews'), screen: 'Reviews', testID: 'profile-my-reviews' },
    { icon: 'help-circle', label: t('howit_header'), screen: 'HowItWorks', testID: 'profile-how-it-works' },
    { icon: 'info', label: t('about_title'), screen: 'About', testID: 'profile-about' },
  ];

  const profileSwitchCopy = PROFILE_SWITCH_COPY[uiLang] || PROFILE_SWITCH_COPY.RU;
  const alternateProfile = roleProfiles.find(item => item.active !== true && item.role !== role);
  const otherRole = isDriver ? 'client' : 'driver';
  const openCreateRoleProfile = () => {
    setNewProfileName(''); setProfileCode(''); setProfileChallenge(null); setProfileActionError(''); setProfileModalOpen(true);
  };
  const switchToAlternateProfile = async () => {
    if (!alternateProfile?.id) { openCreateRoleProfile(); return; }
    const confirmed = await askConfirm(profileSwitchCopy.switch, profileSwitchCopy.confirmSwitch, profileSwitchCopy.switch);
    if (!confirmed) return;
    setProfileBusy(true); setProfileActionError('');
    try {
      const result = await switchProfile(alternateProfile.id);
      if (!result?.ok) Alert.alert(profileSwitchCopy.switch, profileSwitchCopy.genericError);
    } catch { Alert.alert(profileSwitchCopy.switch, profileSwitchCopy.genericError); }
    finally { setProfileBusy(false); }
  };
  const sendProfileCreationCode = async () => {
    if (newProfileName.trim().length < 2) { setProfileActionError(profileSwitchCopy.nameRequired); return; }
    setProfileBusy(true); setProfileActionError('');
    try {
      const result = await regAPI.requestRoleProfileChallenge(otherRole);
      if (!result?.ok) { setProfileActionError(profileSwitchCopy.genericError); return; }
      setProfileChallenge(result.challenge_id);
      if (result.code) setProfileCode(String(result.code));
      Alert.alert(profileSwitchCopy.codeLabel, result.code ? `${profileSwitchCopy.codeSent} ${result.code}` : profileSwitchCopy.codeSent);
    } catch { setProfileActionError(profileSwitchCopy.genericError); }
    finally { setProfileBusy(false); }
  };
  const createAndSwitchProfile = async () => {
    if (!profileChallenge || newProfileName.trim().length < 2 || !profileCode.trim()) {
      setProfileActionError(!profileChallenge ? profileSwitchCopy.genericError : profileSwitchCopy.nameRequired);
      return;
    }
    setProfileBusy(true); setProfileActionError('');
    try {
      const created = await regAPI.createRoleProfile({ challengeId: profileChallenge, code: profileCode.trim(), name: newProfileName.trim() });
      if (!created?.ok || !created.profile?.id) { setProfileActionError(profileSwitchCopy.genericError); return; }
      const switched = await switchProfile(created.profile.id);
      if (!switched?.ok) { setProfileActionError(profileSwitchCopy.genericError); return; }
      setProfileModalOpen(false);
    } catch { setProfileActionError(profileSwitchCopy.genericError); }
    finally { setProfileBusy(false); }
  };

  const specsLine = isDriver
    ? [
        visibleProfile.truckType ? t(`vt_${visibleProfile.truckType}`) : t('tent'),
        visibleProfile.capacity_tons != null && visibleProfile.capacity_tons !== '' ? `${visibleProfile.capacity_tons} ${tonUnit}` : null,
        visibleProfile.available_m3 != null && visibleProfile.available_m3 !== '' ? `${visibleProfile.available_m3} ${cubicMeterUnit}` : null,
      ].filter(Boolean).join(' · ')
    : [
        visibleProfile.company_type ? t(visibleProfile.company_type) : null,
        localizePlace(visibleProfile.city, uiLang),
      ].filter(Boolean).join(' · ');

  const phoneRoleLine = `${session?.user?.phone || ''} · ${isDriver ? t('role_driver') : t('role_shipper')}`;
  const PRO_FIELDS = ['legal_form', 'china_experience_years', 'favorite_borders', 'emergency_contact'];
  const proFilled = isDriver
    ? PRO_FIELDS.filter(k => {
        const v = visibleProfile[k];
        if (v == null || v === '') return false;
        if (Array.isArray(v)) return v.length > 0;
        return true;
      }).length
    : 0;
  const proTotal = PRO_FIELDS.length;
  const proPercent = Math.round((proFilled / proTotal) * 100);
  const proActive = isDriver && proFilled === proTotal;
  const proRemaining = proTotal - proFilled;
  const proStatusTitle = proActive ? t('pro_active_badge') : t('pro_inactive_badge');
  const verificationStatusText = visibleProfile.is_verified ? t('verification_passed_short') : '';

  const itemsWord = (n) => {
    const lang = getLanguage();
    if (lang !== 'RU') return t('pro_progress_items_many');
    const abs = Math.abs(n) % 100;
    const last = abs % 10;
    if (abs >= 11 && abs <= 14) return t('pro_progress_items_many');
    if (last === 1) return t('pro_progress_items_one');
    if (last >= 2 && last <= 4) return t('pro_progress_items_few');
    return t('pro_progress_items_many');
  };

  return (
    <SafeAreaView style={[s.container, { backgroundColor: theme.bg }]} edges={['top']}>
        <View style={s.headerRow}>
          <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1, gap: 8 }}>
            {navigation.canGoBack?.() ? (
              <TouchableOpacity style={s.backButton} onPress={() => navigation.goBack()} testID="profile-back" accessibilityRole="button" accessibilityLabel={t('back')}>
                <Feather name="arrow-left" size={24} color={theme.text} />
              </TouchableOpacity>
            ) : null}
            <GradientText style={s.title} colors={[accent, accent]}>{t('profile')}</GradientText>
          </View>
          <HelpButton accent={accent} />
        </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        {roleProfilesAvailable ? (
          <TouchableOpacity
            style={[s.profileSwitchCard, { backgroundColor: theme.card, borderColor: theme.border }]}
            onPress={alternateProfile ? switchToAlternateProfile : openCreateRoleProfile}
            disabled={profileBusy}
            accessibilityRole="button"
            accessibilityLabel={profileSwitchCopy.switch}
            testID="profile-switch-action"
          >
            {profileBusy ? <ActivityIndicator size="small" color={accent} /> : <Feather name="users" size={19} color={accent} />}
            <Text style={[s.profileSwitchText, { color: theme.text }]}>{profileSwitchCopy.switch}</Text>
            <Feather name="chevron-right" size={18} color={theme.textMuted} />
          </TouchableOpacity>
        ) : null}
        <View style={[s.profileCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
          {visibleProfile.avatar_url ? (
            <Image source={{ uri: visibleProfile.avatar_url }} style={[s.avatar, { borderColor: accent + '40' }]} />
          ) : (
            <View style={[s.avatar, { backgroundColor: accent + '20', borderColor: accent + '30' }]}>
              <Feather name={isDriver ? 'truck' : 'package'} size={24} color={accent} />
            </View>
          )}
          <View style={s.profileInfo}>
            <View style={s.profileNameRow}>
              <Text style={[s.name, { color: theme.text }]} numberOfLines={1}>{visibleProfile.display_name || visibleProfile.full_name || t('add_name')}</Text>
              {visibleProfile.is_verified ? (
                <View style={[s.verifiedDot, { backgroundColor: '#168759' }]}>
                  <Feather name="check" size={10} color="#fff" />
                </View>
              ) : null}
            </View>
            <View style={s.profileMetaRow}>
              <Text style={[s.phone, { color: theme.textMuted }]} numberOfLines={1}>{phoneRoleLine}</Text>
              {isDriver && (visibleProfile.rating || visibleProfile.rating === 0) ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: 6 }}>
                  <Feather name="star" size={12} color="#D97706" />
                  <Text style={[s.ratingInline, { color: '#D97706' }]}>{visibleProfile.rating || 5.0}</Text>
                </View>
              ) : null}
            </View>
            {specsLine ? <Text style={[s.subtitle, { color: theme.textSecondary }]} numberOfLines={1}>{specsLine}</Text> : null}
            {isDriver ? (() => {
              const tr = driverTier({ confirmed: visibleProfile.doc_confirmed, trips: visibleProfile.completed_trips, rating: visibleProfile.rating });
              return (
                <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 4 }}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: tr.color }}>{tr.emoji} {t(tr.key)}</Text>
                  <Text style={{ fontSize: 12, color: theme.textMuted }}>{`  ·  ${tr.pct}/100`}</Text>
                </View>
              );
            })() : null}
          </View>
          <TouchableOpacity style={s.editBtnInline} onPress={() => navigation.navigate('EditProfile', { role })} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Feather name="edit-2" size={16} color={theme.textMuted} />
          </TouchableOpacity>
        </View>

        {!!session?.user?.id && ['driver', 'client'].includes(role) ? (
          <TouchableOpacity
            style={[s.expenseCard, { backgroundColor: baseV1.driverSoft, borderColor: baseV1.driver }]}
            onPress={() => navigation.navigate('DriverExpenses', { role, targetId: session?.user?.id })}
            activeOpacity={0.7}
            testID="profile-my-expenses"
            accessibilityRole="button"
            accessibilityLabel={expenseCopy.title}
            accessibilityHint={isDriver ? expenseCopy.privacy : expenseCopy.title}
          >
            <View style={[s.expenseIconWrap, { backgroundColor: theme.card }]}>
              <Feather name="book-open" size={24} color={baseV1.driver} />
            </View>
            <View style={s.expenseCardText}>
              <Text style={[s.expenseTitle, { color: theme.text }]}>{expenseCopy.title}</Text>
              {isDriver && <Text style={[s.expenseSubtitle, { color: theme.text }]}>{expenseCopy.privacy}</Text>}
            </View>
            <Feather name="chevron-right" size={22} color={baseV1.driver} />
          </TouchableOpacity>
        ) : null}

        {ADVANCED_VERIFICATION_VISIBLE && isDriver ? (
          <View style={[s.proCard, { backgroundColor: theme.card, borderColor: proActive ? accent : theme.border }]}>
            <View style={s.proHeader}>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Feather name="star" size={15} color={theme.text} />
                  <Text style={[s.proTitle, { color: theme.text }]}>{proStatusTitle}</Text>
                </View>
                {proActive ? (
                  <Text style={[s.proSub, { color: theme.textMuted }]}>{verificationStatusText}{verificationStatusText && IS_BETA ? ' · ' : ''}{IS_BETA ? t('pro_beta_note') : ''}</Text>
                ) : (
                  <Text style={[s.proSub, { color: theme.textMuted }]}>{t('pro_progress_remaining')} {proRemaining} {itemsWord(proRemaining)}</Text>
                )}
              </View>
              <View style={[s.proStatusBadge, { backgroundColor: proActive ? '#E9F6EF' : theme.bg, borderColor: proActive ? accent : theme.border }]}>
                <Feather name={proActive ? 'check-circle' : 'alert-circle'} size={14} color={proActive ? accent : theme.textMuted} />
                <Text style={[s.proStatusBadgeText, { color: proActive ? accent : theme.textMuted }]}>{proActive ? t('done') : `${t('pro_progress_filled')} ${proFilled}/${proTotal}`}</Text>
              </View>
            </View>
            <View style={[s.proTrack, { backgroundColor: theme.bg }]}><View style={[s.proFill, { width: `${proPercent}%`, backgroundColor: accent }]} /></View>
            {!proActive ? (
              <Button
                title={t('pro_become_btn')}
                fullWidth
                onPress={() => {
                  if ((verificationLevel || 0) >= 2) navigation.navigate('EditProfile', { role, focus: 'pro' });
                  else navigation.navigate('Citizenship');
                }}
                testID="profile-pro-cta"
                accessibilityLabel={t('pro_become_btn')}
                style={{ marginTop: 12 }}
              />
            ) : null}
          </View>
        ) : null}

        <View style={[s.menuGroup, { backgroundColor: theme.card, borderColor: theme.border }]}>
          {menuItems.map((item, idx) => (
            <React.Fragment key={item.label}>
              {idx > 0 ? <View style={[s.menuSeparator, { backgroundColor: theme.border }]} /> : null}
              <TouchableOpacity style={s.menuRow} onPress={() => item.screen && navigation.navigate(item.screen, { role, targetId: session?.user?.id, ...(item.params || {}) })} activeOpacity={0.6} testID={item.testID} accessibilityLabel={item.label}>
                <View style={[s.menuIconWrap, { backgroundColor: theme.bg }]}><Feather name={item.icon} size={18} color={theme.textMuted} /></View>
                <View style={{ flex: 1 }}>
                  <Text style={[s.menuLabel, { color: theme.text }]}>{item.label}</Text>
                  {item.sub ? <Text style={[s.menuSub, { color: theme.textMuted }]}>{item.sub}</Text> : null}
                </View>
                {item.badgeCount > 0 ? (
                  <View style={s.menuUnreadBadge} testID={`${item.testID}-badge`}>
                    <Text style={s.menuUnreadText}>
                      {item.badgeCount > 9 ? '9+' : item.badgeCount}
                    </Text>
                  </View>
                ) : null}
                <Feather name="chevron-right" size={18} color={theme.textMuted} />
              </TouchableOpacity>
            </React.Fragment>
          ))}
        </View>

        <View style={[s.settingsCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <View style={s.settingsRow}>
            <Text style={[s.settingLabel, { color: theme.text }]}>{t('theme_label')}</Text>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <TouchableOpacity testID="theme-toggle-light" accessibilityRole="button" accessibilityState={{ selected: !isDark }} accessibilityLabel={t('theme_light')} style={[s.themeBtn, { backgroundColor: isDark ? 'transparent' : accent, borderColor: isDark ? theme.border : accent }]} onPress={() => { if (isDark) toggleTheme(); }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}><Feather name="sun" size={13} color={isDark ? theme.textMuted : onAccent} /><Text style={[s.themeBtnText, { color: isDark ? theme.textMuted : onAccent }]}>{t('theme_light')}</Text></View>
              </TouchableOpacity>
              <TouchableOpacity testID="theme-toggle-dark" accessibilityRole="button" accessibilityState={{ selected: isDark }} accessibilityLabel={t('theme_dark')} style={[s.themeBtn, { backgroundColor: isDark ? accent : 'transparent', borderColor: isDark ? accent : theme.border }]} onPress={() => { if (!isDark) toggleTheme(); }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}><Feather name="moon" size={13} color={isDark ? onAccent : theme.textMuted} /><Text style={[s.themeBtnText, { color: isDark ? onAccent : theme.textMuted }]}>{t('theme_dark')}</Text></View>
              </TouchableOpacity>
            </View>
          </View>

          <View style={[s.settingsRow, s.languageSetting]}>
            <View style={s.languageLabel}><Feather name="globe" size={14} color={theme.text} /><Text style={[s.settingLabel, { color: theme.text }]}>{t('language')}</Text></View>
            <LanguageSwitcher testID="profile-language-switcher" optionTestIDPrefix="profile-lang" />
          </View>

        </View>

        {Platform.OS === 'web' ? (
          <TouchableOpacity style={s.versionRow} onPress={async () => {
            try {
              if (typeof caches !== 'undefined') {
                const ks = await caches.keys();
                await Promise.all(ks.map(k => caches.delete(k)));
              }
              if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
                const regs = await navigator.serviceWorker.getRegistrations();
                await Promise.all(regs.map(r => r.unregister()));
              }
              if (typeof window !== 'undefined') window.location.reload(true);
            } catch {}
          }}>
            <Text style={[s.versionText, { color: theme.textMuted }]}>{APP_VERSION_LABEL}</Text>
          </TouchableOpacity>
        ) : (
          <Text style={[s.versionRow, s.versionText, { color: theme.textMuted }]}>{APP_VERSION_LABEL}</Text>
        )}

        {QA_HOOK_ALLOWED ? (
          <TouchableOpacity style={s.logoutBtn} onPress={async () => { try { await signOut(); } catch {} }} testID="qa-debug-logout" accessibilityLabel="QA debug logout">
            <Text style={s.logoutText}>QA logout (dev only)</Text>
          </TouchableOpacity>
        ) : null}

        {QA_HOOK_ALLOWED ? (
          <TouchableOpacity style={s.logoutBtn} onPress={() => navigation.navigate('Citizenship')} testID="qa-open-verification" accessibilityLabel="QA open verification">
            <Text style={s.logoutText}>QA verification (dev only)</Text>
          </TouchableOpacity>
        ) : null}

        <TouchableOpacity style={s.logoutBtn} onPress={async () => {
          const ok = await askConfirm(t('logout_title') || t('logout'), t('logout_message'), t('logout_confirm') || t('logout'));
          if (!ok) return;
          try {
            const result = await signOut();
            if (result?.ok === false) Alert.alert(t('logout'), t('generic_error'));
          } catch {
            Alert.alert(t('logout'), t('generic_error'));
          }
        }} testID="profile-logout">
          <Text style={s.logoutText}>{t('logout')}</Text>
        </TouchableOpacity>
      </ScrollView>
      <Modal transparent visible={profileModalOpen} animationType="fade" onRequestClose={() => setProfileModalOpen(false)}>
        <View style={s.profileModalOverlay}>
          <View style={[s.profileModalCard, { backgroundColor: theme.card, borderColor: theme.border }]} testID="profile-create-modal">
            <Text style={[s.profileModalTitle, { color: theme.text }]}>{profileSwitchCopy.createTitle}</Text>
            <Text style={[s.profileModalSubtitle, { color: theme.textMuted }]}>{otherRole === 'driver' ? t('role_driver') : t('role_shipper')}</Text>
            <TextInput value={newProfileName} onChangeText={setNewProfileName} placeholder={profileSwitchCopy.name} placeholderTextColor={theme.textMuted} style={[s.profileModalInput, { color: theme.text, borderColor: theme.border }]} maxLength={80} testID="profile-create-name" />
            {profileChallenge ? <TextInput value={profileCode} onChangeText={setProfileCode} placeholder={profileSwitchCopy.code} placeholderTextColor={theme.textMuted} style={[s.profileModalInput, { color: theme.text, borderColor: theme.border }]} keyboardType="number-pad" maxLength={8} testID="profile-create-code" /> : null}
            {profileActionError ? <Text style={s.profileModalError} accessibilityRole="alert">{profileActionError}</Text> : null}
            {!profileChallenge ? (
              <TouchableOpacity style={[s.profileModalButton, { backgroundColor: accent }]} onPress={sendProfileCreationCode} disabled={profileBusy} testID="profile-create-send-code">
                <Text style={s.profileModalButtonText}>{profileBusy ? '…' : profileSwitchCopy.sendCode}</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity style={[s.profileModalButton, { backgroundColor: accent }]} onPress={createAndSwitchProfile} disabled={profileBusy} testID="profile-create-submit">
                <Text style={s.profileModalButtonText}>{profileBusy ? '…' : profileSwitchCopy.create}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity onPress={() => setProfileModalOpen(false)} style={s.profileModalCancel} testID="profile-create-cancel">
              <Text style={[s.profileModalCancelText, { color: theme.textMuted }]}>{profileSwitchCopy.cancel}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
      <AppConfirmModal visible={!!confirmDialog} title={confirmDialog?.title} message={confirmDialog?.message} cancelLabel={t('cancel')} confirmLabel={confirmDialog?.confirmLabel || t('confirm')} onCancel={() => settleConfirm(false)} onConfirm={() => settleConfirm(true)} testID="profile-confirm-modal" />
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  container: { flex: 1 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 },
  backButton: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 19, fontWeight: '700', letterSpacing: -0.2 },
  proCard: { borderRadius: 10, borderWidth: 1, padding: 14, marginBottom: 14 },
  proHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 10 },
  proTitle: { fontSize: 14, fontWeight: '700' },
  proSub: { fontSize: 11, marginTop: 2 },
  proStatusBadge: { minHeight: 30, borderRadius: 15, borderWidth: 1, paddingHorizontal: 9, flexDirection: 'row', alignItems: 'center', gap: 5 },
  proStatusBadgeText: { fontSize: 12, fontWeight: '900' },
  proTrack: { height: 6, borderRadius: 3, overflow: 'hidden' },
  proFill: { height: '100%', borderRadius: 3 },
  becomeDriverBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 14, paddingHorizontal: 16, borderRadius: 14 },
  becomeDriverText: { color: '#FFF', fontSize: 14, fontWeight: '800', flex: 1 },
  profileCard: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 14, borderWidth: 1, marginBottom: 14, position: 'relative' },
  profileSwitchCard: { minHeight: 52, borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, marginBottom: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  profileSwitchText: { flex: 1, fontSize: 14, fontWeight: '700' },
  profileModalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 20 },
  profileModalCard: { borderWidth: 1, borderRadius: 18, padding: 18 },
  profileModalTitle: { fontSize: 18, fontWeight: '800' },
  profileModalSubtitle: { fontSize: 13, marginTop: 4, marginBottom: 14 },
  profileModalInput: { minHeight: 46, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, marginBottom: 10, fontSize: 15 },
  profileModalError: { color: '#D03B3B', fontSize: 12, marginBottom: 8 },
  profileModalButton: { minHeight: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  profileModalButtonText: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
  profileModalCancel: { alignItems: 'center', paddingVertical: 12 },
  profileModalCancelText: { fontSize: 13, fontWeight: '700' },
  avatar: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', borderWidth: 2 },
  profileInfo: { flex: 1, gap: 3 },
  profileNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { fontSize: 16, fontWeight: '700', flexShrink: 1 },
  verifiedDot: { width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  profileMetaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'nowrap' },
  phone: { fontSize: 12, flexShrink: 1 },
  ratingInline: { fontSize: 12, fontWeight: '700', flexShrink: 0 },
  subtitle: { fontSize: 12 },
  editBtnInline: { position: 'absolute', top: 10, right: 10, padding: 4 },
  expenseCard: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 16, borderWidth: 1.5, padding: 16, minHeight: 100, marginBottom: 14 },
  expenseIconWrap: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  expenseCardText: { flex: 1, minWidth: 0 },
  expenseTitle: { fontSize: 18, fontWeight: '800' },
  expenseSubtitle: { fontSize: 12, lineHeight: 18, marginTop: 4 },
  menuGroup: { borderRadius: 10, borderWidth: 1, marginBottom: 14, overflow: 'hidden' },
  menuRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 13 },
  menuSeparator: { height: StyleSheet.hairlineWidth, marginLeft: 50 },
  menuIconWrap: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  menuLabel: { fontSize: 14, fontWeight: '600' },
  menuSub: { fontSize: 11, marginTop: 1 },
  settingsCard: { borderRadius: 10, padding: 12, borderWidth: 1, marginBottom: 12 },
  settingsRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  settingLabel: { fontSize: 13, fontWeight: '600' },
  themeBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, borderWidth: 1 },
  themeBtnText: { fontSize: 12, fontWeight: '700' },
  languageSetting: { marginTop: 12, gap: 12, flexWrap: 'wrap' },
  languageLabel: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pushBtn: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 12, borderRadius: 10, borderWidth: 1, marginTop: 12 },
  configureBtn: { fontSize: 12, fontWeight: '700' },
  versionRow: { alignItems: 'center', paddingVertical: 10, marginBottom: 6 },
  versionText: { fontSize: 11, fontWeight: '500' },
  logoutBtn: { paddingVertical: 16, alignItems: 'center', marginTop: 8 },
  logoutText: { color: '#57534E', fontSize: 13 },
});
