import { localizeUiText } from '../utils/additionalLocales.js';
import { sessionRole } from '../utils/publicationSession';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, Alert, Platform, Image, Modal, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import Feather from '@expo/vector-icons/Feather';
import { getLanguage } from '../utils/i18n';
import { useI18n } from '../utils/useI18n';
import { useTheme } from '../utils/ThemeContext';
import { useV1Colors, useShipperCeramicColors } from '../theme/designV1';
import { useAuth } from '../utils/AuthContext';
import { getRoleProfile, saveRoleProfile } from '../utils/store';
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

const ROLE_ACTION_COPY = {
  RU: { switch: 'Сменить профиль', addDriver: 'Добавить профиль водителя', addClient: 'Добавить профиль грузоотправителя', failed: 'Не удалось сменить профиль. Проверьте соединение и повторите.' },
  KK: { switch: 'Профильді ауыстыру', addDriver: 'Жүргізуші профилін қосу', addClient: 'Жүк жөнелтуші профилін қосу', failed: 'Профильді ауыстыру мүмкін болмады. Байланысты тексеріп, қайталаңыз.' },
  ZH: { switch: '切换资料', addDriver: '添加司机资料', addClient: '添加货主资料', failed: '无法切换资料。请检查网络后重试。' },
  EN: { switch: 'Switch profile', addDriver: 'Add driver profile', addClient: 'Add shipper profile', failed: 'Could not switch profile. Check your connection and retry.' },
  TR: { switch: 'Profili değiştir', addDriver: 'Sürücü profili ekle', addClient: 'Gönderici profili ekle', failed: 'Profil değiştirilemedi. Bağlantıyı kontrol edip tekrar deneyin.' },
  UZ: { switch: 'Profilni almashtirish', addDriver: 'Haydovchi profilini qo‘shish', addClient: 'Yuk jo‘natuvchi profilini qo‘shish', failed: 'Profilni almashtirib bo‘lmadi. Ulanishni tekshirib, qayta urinib ko‘ring.' },
  KY: { switch: 'Профилди алмаштыруу', addDriver: 'Айдоочу профилин кошуу', addClient: 'Жүк жөнөтүүчү профилин кошуу', failed: 'Профилди алмаштыруу мүмкүн болгон жок. Байланышты текшерип, кайра аракет кылыңыз.' },
  TG: { switch: 'Иваз кардани профил', addDriver: 'Илова кардани профили ронанда', addClient: 'Илова кардани профили борфиристанда', failed: 'Профил иваз нашуд. Пайвастро санҷида, дубора кӯшиш кунед.' },
  BE: { switch: 'Змяніць профіль', addDriver: 'Дадаць профіль кіроўцы', addClient: 'Дадаць профіль грузаадпраўніка', failed: 'Не ўдалося змяніць профіль. Праверце злучэнне і паспрабуйце яшчэ раз.' },
};

export default function ProfileScreen({ navigation, route }) {
  const { session, signOut, verificationLevel, switchRole, refreshLevel } = useAuth();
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

  const [profile, setProfile] = useState(getRoleProfile(session?.user?.id, role) || {});
  const profileIdentityRef = useRef({ id: session?.user?.id, role });
  const profileRequestRef = useRef(0);
  profileIdentityRef.current = { id: session?.user?.id, role };
  useEffect(() => { setProfile(getRoleProfile(session?.user?.id, role) || {}); }, [role, session?.user?.id]);
  const [roleSwitching, setRoleSwitching] = useState(false);
  const [rolePickerVisible, setRolePickerVisible] = useState(false);
  const [rolePickerStatus, setRolePickerStatus] = useState('loading');
  const [failedRole, setFailedRole] = useState(null);
  const [verifiedRoles, setVerifiedRoles] = useState([]);
  const rolePickerRequest = useRef(0);
  const rolePickerOwner = useRef(session?.user?.id);
  rolePickerOwner.current = session?.user?.id;
  useEffect(() => { rolePickerRequest.current += 1; setRolePickerVisible(false); setVerifiedRoles([]); return () => { rolePickerRequest.current += 1; }; }, [session?.user?.id, role]);
  const roleActionLock = useRef(false);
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
    const request = ++profileRequestRef.current;
    const owner = session?.user?.id;
    const current = () => request === profileRequestRef.current
      && profileIdentityRef.current.id === owner && profileIdentityRef.current.role === role;
    try {
      const token = await storage.get('ur_reg_token');
      if (!token) return;
      const r = await fetch(`${API_BASE}/users/me`, { headers: { 'Authorization': `Bearer ${token}` } });
      let st = null;
      if (role === 'driver') { try { st = await regAPI.status(); } catch {} }
      let completedTrips = 0;
      try { const dash = await marketAPI.myDashboard(); completedTrips = countCompletedTrips(dash?.my_deals); } catch {}
      if (r.ok) {
        const d = await r.json();
        if (!current()) return;
        setProfile(previous => {
          if (!current()) return previous;
          const updated = {
            display_name: d.name || '',
            full_name: d.name || '',
            city: d.city || '',
            bio: d.about || '',
            ...(d.country ? { country: d.country } : {}),
            ...(d.company_name ? { company: d.company_name, company_name: d.company_name } : {}),
            ...(d.contact_email ? { email: d.contact_email } : {}),
            ...(d.messenger_type ? { messenger_type: d.messenger_type } : {}),
            ...(d.messenger_id ? { messenger_id: d.messenger_id } : {}),
            ...(Array.isArray(d.available_roles) ? { available_roles: d.available_roles } : {}),
            ...(role === 'driver' ? {
              ...(st?.vehicle_type ? { truckType: st.vehicle_type } : {}),
              ...(st?.capacity_tons != null ? { capacity_tons: st.capacity_tons } : {}),
              ...(st?.volume_m3 != null ? { available_m3: st.volume_m3 } : {}),
              ...(st?.security_score != null ? { driver_score: st.security_score } : {}),
              ...(st?.status ? { reg_status: st.status } : {}),
              ...(st?.verification_level != null ? { verification_level: st.verification_level } : {}),
              ...(st?.rating != null ? { rating: Number(st.rating) } : {}),
              doc_confirmed: isDocsConfirmed(st),
              completed_trips: completedTrips,
              is_verified: isDocsConfirmed(st),
              ...(d.legal_form ? { legal_form: d.legal_form } : {}),
              ...(d.china_experience_years != null ? { china_experience_years: d.china_experience_years } : {}),
              ...(Array.isArray(d.favorite_borders) ? { favorite_borders: d.favorite_borders } : {}),
              ...(d.emergency_contact ? { emergency_contact: d.emergency_contact } : {}),
              ...(d.passport_intl_url ? { passport_intl_url: d.passport_intl_url } : {}),
              ...(d.tir_book_url ? { tir_book_url: d.tir_book_url } : {}),
              ...(d.cmr_insurance_url ? { cmr_insurance_url: d.cmr_insurance_url } : {}),
            } : {}),
          };
          if (session?.user?.id) saveRoleProfile(session.user.id, role, updated);
          return updated;
        });
      }
    } catch {}
  }, [session?.user?.id, role]);

  useFocusEffect(useCallback(() => {
    fetchProfile();
  }, [fetchProfile]));
  // Владелец 09.10.2026: push приходит, но событие невозможно найти внутри.
  // Доступ к существующей ленте через меню; открытие Profile не читает
  // уведомления и не добавляет второй счётчик чатов.
  const menuItems = [
    ...(session?.user?.id ? [
      { icon: 'briefcase', label: t(isDriver ? 'menu_my_trips' : 'menu_my_cargos'), screen: 'Main', params: { screen: 'MyWork' }, testID: 'profile-my-work' },
      { icon: 'list', label: t(isDriver ? 'tab_feed' : 'tab_feed_client'), screen: 'Main', params: { screen: 'Catalog' }, testID: 'profile-catalog' },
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

  const openMenuItem = item => {
    if (item.screen === 'Main') {
      // Reuse the existing tab navigator, including its filter state and unread subscription.
      navigation.popTo('Main', { role, ...item.params });
    } else if (item.screen) {
      navigation.navigate(item.screen, { role, targetId: session?.user?.id, ...(item.params || {}) });
    }
  };

  const specsLine = isDriver
    ? [
        profile.truckType ? t(`vt_${profile.truckType}`) : t('tent'),
        profile.capacity_tons != null && profile.capacity_tons !== '' ? `${profile.capacity_tons} ${tonUnit}` : null,
        profile.available_m3 != null && profile.available_m3 !== '' ? `${profile.available_m3} ${cubicMeterUnit}` : null,
      ].filter(Boolean).join(' · ')
    : [
        profile.company_type ? t(profile.company_type) : null,
        localizePlace(profile.city, uiLang),
      ].filter(Boolean).join(' · ');

  const phoneRoleLine = [isDriver ? t('role_driver') : t('role_shipper'), session?.user?.phone].filter(Boolean).join(' · ');
  const PRO_FIELDS = ['legal_form', 'china_experience_years', 'favorite_borders', 'emergency_contact'];
  const proFilled = isDriver
    ? PRO_FIELDS.filter(k => {
        const v = profile[k];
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
  const verificationStatusText = profile.is_verified ? t('verification_passed_short') : '';
  const roleCopies = ROLE_ACTION_COPY[uiLang] || ROLE_ACTION_COPY.EN;
  const pickerCopy = ({
    RU: { active: 'Активен', missing: 'Нужно заполнить', ready: 'Переключить', loading: 'Загружаем профили…', error: 'Не удалось загрузить профили', retry: 'Повторить' },
    KK: { active: 'Белсенді', missing: 'Толтыру қажет', ready: 'Ауыстыру', loading: 'Профильдер жүктелуде…', error: 'Профильдерді жүктеу мүмкін болмады', retry: 'Қайталау' },
    ZH: { active: '当前', missing: '需要填写', ready: '切换', loading: '正在加载资料…', error: '无法加载资料', retry: '重试' },
    EN: { active: 'Active', missing: 'Complete profile', ready: 'Switch', loading: 'Loading profiles…', error: 'Could not load profiles', retry: 'Retry' },
    TR: { active: 'Aktif', missing: 'Doldurulmalı', ready: 'Değiştir', loading: 'Profiller yükleniyor…', error: 'Profiller yüklenemedi', retry: 'Tekrar dene' },
    UZ: { active: 'Faol', missing: 'To‘ldirish kerak', ready: 'Almashtirish', loading: 'Profillar yuklanmoqda…', error: 'Profillarni yuklab bo‘lmadi', retry: 'Qayta urinish' },
    KY: { active: 'Активдүү', missing: 'Толтуруу керек', ready: 'Алмаштыруу', loading: 'Профилдер жүктөлүүдө…', error: 'Профилдер жүктөлгөн жок', retry: 'Кайталоо' },
    TG: { active: 'Фаъол', missing: 'Пур кардан лозим', ready: 'Иваз кардан', loading: 'Профилҳо бор мешаванд…', error: 'Профилҳо бор нашуданд', retry: 'Такрор' },
    BE: { active: 'Актыўны', missing: 'Трэба запоўніць', ready: 'Пераключыць', loading: 'Загрузка профіляў…', error: 'Не ўдалося загрузіць профілі', retry: 'Паўтарыць' },
  })[uiLang] || { active: 'Active', missing: 'Complete profile', ready: 'Switch', loading: 'Loading profiles…', error: 'Could not load profiles', retry: 'Retry' };
  const closeRolePicker = () => { rolePickerRequest.current += 1; setRolePickerVisible(false); };
  const loadRolePicker = async () => {
    const request = ++rolePickerRequest.current;
    const owner = session?.user?.id;
    setRolePickerStatus('loading');
    setFailedRole(null);
    setVerifiedRoles([]);
    let data = null;
    try { data = await regAPI.profile(); } catch {}
    if (request !== rolePickerRequest.current || owner !== rolePickerOwner.current) return;
    if (!data || data.id !== owner || !Array.isArray(data.available_roles) || !data.available_roles.includes(role) || data.role !== role) {
      setRolePickerStatus('error');
      if (data?.role && data.role !== role) { try { await refreshLevel?.(); } catch {} }
      return;
    }
    setVerifiedRoles(data.available_roles);
    setRolePickerStatus('ready');
    return data;
  };
  const onRoleAction = () => {
    if (roleActionLock.current || roleSwitching) return;
    setRolePickerVisible(true);
    void loadRolePicker();
  };
  const onSelectRole = async (selectedRole, verified = null) => {
    if (roleActionLock.current || roleSwitching) return;
    if (selectedRole === role) { closeRolePicker(); return; }
    if (!verified && rolePickerStatus !== 'ready') return;
    if (!(verified?.available_roles || verifiedRoles).includes(selectedRole)) {
      closeRolePicker();
      navigation.navigate('EditProfile', { role: selectedRole, addProfile: true });
      return;
    }
    roleActionLock.current = true;
    setRoleSwitching(true);
    const finishSwitch = () => {
      closeRolePicker();
      navigation.reset?.({ index: 0, routes: [{ name: 'Main', params: { role: selectedRole } }] });
    };
    const recover = async () => {
      let me = null;
      try { me = /** @type {{role?: string} | null} */ (/** @type {unknown} */ (await refreshLevel?.())); } catch {}
      if (rolePickerOwner.current !== session?.user?.id) return;
      // The server may have committed a switch whose response was lost.
      if (me?.role === selectedRole) {
        finishSwitch();
        return;
      }
      setFailedRole(selectedRole);
      setRolePickerStatus('error');
    };
    try {
      const result = await switchRole(selectedRole);
      if (result?.ok) finishSwitch();
      else await recover();
    } catch {
      await recover();
    } finally {
      roleActionLock.current = false;
      setRoleSwitching(false);
    }
  };
  const retryRoleAction = async () => {
    const selectedRole = failedRole;
    const data = await loadRolePicker();
    if (selectedRole && data?.available_roles?.includes(selectedRole)) {
      await onSelectRole(selectedRole, data);
    }
  };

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
        <View style={[s.profileCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
          {profile.avatar_url ? (
            <Image source={{ uri: profile.avatar_url }} style={[s.avatar, { borderColor: accent + '40' }]} />
          ) : (
            <View style={[s.avatar, { backgroundColor: accent + '20', borderColor: accent + '30' }]}>
              <Feather name={isDriver ? 'truck' : 'package'} size={24} color={accent} />
            </View>
          )}
          <View style={s.profileInfo}>
            <View style={s.profileNameRow}>
              <Text style={[s.name, { color: theme.text }]} numberOfLines={1}>{profile.display_name || profile.full_name || t('add_name')}</Text>
              {profile.is_verified ? (
                <View style={[s.verifiedDot, { backgroundColor: '#168759' }]}>
                  <Feather name="check" size={10} color="#fff" />
                </View>
              ) : null}
            </View>
            <View style={s.profileMetaRow}>
              <Text style={[s.phone, { color: theme.textMuted }]} numberOfLines={1}>{phoneRoleLine}</Text>
              {isDriver && (profile.rating || profile.rating === 0) ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: 6 }}>
                  <Feather name="star" size={12} color="#D97706" />
                  <Text style={[s.ratingInline, { color: '#D97706' }]}>{profile.rating || 5.0}</Text>
                </View>
              ) : null}
            </View>
            <TouchableOpacity
              style={[s.profileRoleAction, { borderColor: accent + '66', backgroundColor: accent + '12' }]}
              onPress={onRoleAction}
              disabled={roleSwitching}
              testID="profile-switch-role"
              accessibilityRole="button"
              accessibilityLabel={roleCopies.switch}
              accessibilityState={{ disabled: roleSwitching }}
            >
              <Text style={[s.profileRoleActionText, { color: accent }]} numberOfLines={1}>{roleCopies.switch}</Text>
            </TouchableOpacity>
            {specsLine ? <Text style={[s.subtitle, { color: theme.textSecondary }]} numberOfLines={1}>{specsLine}</Text> : null}
            {isDriver ? (() => {
              const tr = driverTier({ confirmed: profile.doc_confirmed, trips: profile.completed_trips, rating: profile.rating });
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

        {isDriver && session?.user?.role === 'driver' ? (
          <TouchableOpacity
            style={[s.expenseCard, { backgroundColor: baseV1.driverSoft, borderColor: baseV1.driver }]}
            onPress={() => navigation.navigate('DriverExpenses', { role, targetId: session?.user?.id })}
            activeOpacity={0.7}
            testID="profile-my-expenses"
            accessibilityRole="button"
            accessibilityLabel={expenseCopy.title}
            accessibilityHint={expenseCopy.privacy}
          >
            <View style={[s.expenseIconWrap, { backgroundColor: theme.card }]}>
              <Feather name="book-open" size={24} color={baseV1.driver} />
            </View>
            <View style={s.expenseCardText}>
              <Text style={[s.expenseTitle, { color: theme.text }]}>{expenseCopy.title}</Text>
              <Text style={[s.expenseSubtitle, { color: theme.text }]}>{expenseCopy.privacy}</Text>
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
              <TouchableOpacity style={s.menuRow} onPress={() => openMenuItem(item)} activeOpacity={0.6} testID={item.testID} accessibilityLabel={item.label}>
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
      <Modal visible={rolePickerVisible} transparent animationType="fade" onRequestClose={closeRolePicker}>
        <View style={s.rolePickerBackdrop}>
          <View style={[s.rolePickerCard, { backgroundColor: theme.card }]} accessibilityViewIsModal>
            <Text style={[s.rolePickerTitle, { color: theme.text }]}>{roleCopies.switch}</Text>
            {rolePickerStatus === 'loading' ? <View style={s.rolePickerStatus}><ActivityIndicator color={accent} /><Text style={{ color: theme.textSecondary }}>{pickerCopy.loading}</Text></View> : null}
            {rolePickerStatus === 'error' ? <View style={s.rolePickerStatus}><Text style={{ color: theme.text }}>{failedRole ? roleCopies.failed : pickerCopy.error}</Text><TouchableOpacity accessibilityRole="button" onPress={failedRole ? retryRoleAction : loadRolePicker} testID="profile-role-retry"><Text style={{ color: accent }}>{pickerCopy.retry}</Text></TouchableOpacity></View> : null}
            {['driver', 'client'].map((item) => <TouchableOpacity key={item} accessibilityRole="button" testID={`profile-role-${item}`} disabled={roleSwitching || (item !== role && rolePickerStatus !== 'ready')} onPress={() => onSelectRole(item)} style={[s.rolePickerRow, { borderColor: theme.border }]}>
              <Text style={[s.rolePickerName, { color: theme.text }]}>{t(item === 'driver' ? 'role_driver' : 'role_shipper')}</Text>
              <Text style={{ color: theme.textSecondary }}>{item === role ? pickerCopy.active : rolePickerStatus === 'ready' ? (verifiedRoles.includes(item) ? pickerCopy.ready : pickerCopy.missing) : '—'}</Text>
            </TouchableOpacity>)}
            <TouchableOpacity accessibilityRole="button" onPress={closeRolePicker} disabled={roleSwitching} style={s.rolePickerCancel} testID="profile-role-cancel"><Text style={{ color: accent }}>{t('cancel')}</Text></TouchableOpacity>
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
  avatar: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', borderWidth: 2 },
  profileInfo: { flex: 1, gap: 3 },
  profileNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { fontSize: 16, fontWeight: '700', flexShrink: 1 },
  verifiedDot: { width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  profileMetaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'nowrap' },
  profileRoleAction: { alignSelf: 'flex-start', minHeight: 32, justifyContent: 'center', borderWidth: 1, borderRadius: 16, paddingHorizontal: 12, marginTop: 5, maxWidth: '100%' },
  profileRoleActionText: { fontSize: 12, fontWeight: '800' },
  rolePickerBackdrop: { flex: 1, justifyContent: 'center', padding: 20, backgroundColor: 'rgba(0,0,0,0.5)' },
  rolePickerCard: { borderRadius: 18, padding: 18, gap: 10 },
  rolePickerTitle: { fontSize: 20, fontWeight: '700', marginBottom: 4 },
  rolePickerStatus: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  rolePickerRow: { minHeight: 58, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  rolePickerName: { fontSize: 16, fontWeight: '600', flexShrink: 1 },
  rolePickerCancel: { minHeight: 44, justifyContent: 'center', alignItems: 'center' },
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
