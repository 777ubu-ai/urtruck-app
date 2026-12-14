import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Image, ActivityIndicator, Alert, Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useI18n } from '../utils/useI18n';
import { useAuth } from '../utils/AuthContext';
import { useToast } from '../components/Toast';
import { getRoleProfile, saveRoleProfile, saveProfile } from '../utils/store';
import Screen from '../components/ui/v1/Screen';
import BrandHeader from '../components/ui/v1/BrandHeader';
import Field from '../components/ui/v1/Field';
import PrimaryButton from '../components/ui/v1/PrimaryButton';
import BottomSheet from '../components/ui/v1/BottomSheet';
import HelpButton from '../components/HelpButton';
import { useDraft, clearDraft } from '../utils/useDraft';
import { regAPI } from '../utils/registration';
import { uploadProDoc } from '../utils/proDocs';
import {v1Colors, useV1Colors, useShipperCeramicColors, v1Spacing, v1Typography, v1AccentFor, v1Radius} from '../theme/designV1';
import Feather from '@expo/vector-icons/Feather';
import AppConfirmModal from '../components/ui/AppConfirmModal';
import { localizePlace } from '../utils/places';

const BORDERS = ['Нур Жолы', 'Калжат', 'Достык', 'Бахты', 'Майкапчагай', 'Хоргос'];
const MESSENGERS = [
  { k: 'wechat', label: 'WeChat', icon: 'message-circle' },
  { k: 'whatsapp', label: 'WhatsApp', icon: 'phone' },
  { k: 'telegram', label: 'Telegram', icon: 'send' },
  { k: 'viber', label: 'Viber', icon: 'phone-call' },
];

// EditProfileScreen — design v1, screens 05 (driver) & 06 (cargo owner).
//
// Backend logic preserved:
//   - PATCH /api/v1/users/me with {name, city, about}
//   - local saveProfile() mirror so ProfileScreen sees the new values immediately
// Vehicle / plate / capacity edit fields existed in the previous version of
// this screen — they're temporarily out of stage 1 (no macro covers them).
// Existing values are kept untouched in the local profile cache; a future
// stage-2 "Transport" screen will edit them. Nothing is lost.

export default function EditProfileScreen({ navigation, route }) {
  const baseV1 = useV1Colors();
  const shipper = useShipperCeramicColors();
  const { role, addProfile = false } = route.params || {};
  const isDriver = role === 'driver';
  const v1 = isDriver ? baseV1 : shipper;
  const s = React.useMemo(() => StyleSheet.create({

  title: { ...v1Typography.h1, textAlign: 'center', marginTop: v1Spacing.md },
  subtitle: { ...v1Typography.bodyMd, textAlign: 'center', marginTop: 6, marginBottom: v1Spacing.md },
  avatarWrap: { alignItems: 'center', marginVertical: v1Spacing.md, gap: 6 },
  avatar: {
    width: 86, height: 86, borderRadius: 43, borderWidth: 2,
    alignItems: 'center', justifyContent: 'center',
  },
  avatarPlaceholder: { fontSize: 36 },
  cameraBadge: {
    position: 'absolute', bottom: 4, right: -4,
    width: 26, height: 26, borderRadius: 13,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 2, borderColor: v1.bg,
  },
  cameraIcon: { fontSize: 12 },
  avatarHint: { fontSize: 12, fontWeight: '700' },
  infoBox: {
    borderWidth: 1, borderRadius: v1Radius.field,
    padding: 12, marginTop: v1Spacing.sm, marginBottom: v1Spacing.md,
  },
  infoText: { fontSize: 12, fontWeight: '600', lineHeight: 17 },
  skipRow: { alignItems: 'center', marginTop: v1Spacing.md, paddingVertical: 8 },
  skipText: { fontSize: 13, fontWeight: '700' },
  deleteRow: { alignItems: 'center', marginTop: 4, marginBottom: v1Spacing.lg || 20, paddingVertical: 12, minHeight: 44, justifyContent: 'center' },
  deleteText: { fontSize: 14, fontWeight: '700', color: '#EF4444' },

  // PR-D1: PRO-секция (driver only)
  proSection: { marginTop: v1Spacing.md },
  proSectionTitle: {
    fontSize: 11, fontWeight: '800', color: v1.textMuted,
    letterSpacing: 0.6, textTransform: 'uppercase',
    marginTop: v1Spacing.md, marginBottom: 6, marginLeft: 4,
  },
  radioRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
  radioDot: {
    width: 18, height: 18, borderRadius: 9, borderWidth: 2,
    alignItems: 'center', justifyContent: 'center',
  },
  radioInner: { width: 8, height: 8, borderRadius: 4 },
  radioLabel: { fontSize: 14, color: v1.text },
  bordersWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  borderChip: {
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, borderWidth: 1,
  },
  borderChipText: { fontSize: 12, fontWeight: '600' },
  messengerSelector: { minHeight: 52, borderRadius: 14, borderWidth: 1, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 10 },
  messengerSelectorText: { flex: 1, fontSize: 15, fontWeight: '600' },
  messengerOption: { minHeight: 52, borderRadius: 14, borderWidth: 1, paddingHorizontal: 14, marginBottom: 8, flexDirection: 'row', alignItems: 'center', gap: 10 },
  messengerOptionText: { flex: 1, fontSize: 15, fontWeight: '600' },
  helpRow: { position: 'absolute', top: 8, right: 8, zIndex: 10 },
  docRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    padding: 10, borderRadius: 12, borderWidth: 1,
    marginBottom: 8,
  },
  docThumb: { width: 48, height: 48, borderRadius: 8 },
  docPlaceholder: {
    width: 48, height: 48, borderRadius: 8,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.05)',
  },
  docRowLabel: { fontSize: 13, fontWeight: '700' },
  docRowStatus: { fontSize: 11, marginTop: 2 },

  }), [v1]);
  const accent = isDriver ? v1AccentFor(role) : { main: shipper.active, soft: shipper.activeSoft };
  const accentKey = isDriver ? 'driver' : 'cargo';
  const { t, lang } = useI18n();
  const { session, signOut, refreshLevel, switchRole } = useAuth();
  const { toast } = useToast();
  const [deleting, setDeleting] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const askConfirm = (title, message = '', confirmLabel = t('confirm'), destructive = false) => new Promise((resolve) => setConfirmDialog({ title, message, confirmLabel, destructive, resolve }));
  const settleConfirm = (answer) => { setConfirmDialog((current) => { current?.resolve?.(answer); return null; }); };

  const userId = session?.user?.id;
  // A new role starts with its own blank form; copying the active role's local
  // cache would silently carry driver data into a shipper profile (or vice versa).
  const profile = addProfile ? {} : (getRoleProfile(userId, role) || {});

  const [avatar, setAvatar] = useState(profile.avatar_url || null);
  const accountName = addProfile ? (session?.user?.full_name || session?.user?.name || '') : '';
  const [firstName, setFirstName] = useState(profile.first_name || (profile.display_name || accountName).split(' ')[0] || '');
  const [lastName, setLastName] = useState(profile.last_name || (profile.display_name || accountName).split(' ').slice(1).join(' ') || '');
  const [phone, setPhone] = useState(session?.user?.phone || '+7 (***) ***-**-**');
  const [city, setCity] = useState(profile.city || session?.user?.city || '');
  const [country, setCountry] = useState(profile.country || '');
  const editedFields = useRef(new Set());
  const editRevision = useRef(0);
  const editField = (key, setter) => (value) => { editedFields.current.add(key); editRevision.current += 1; setter(value); };
  const [email, setEmail] = useState(profile.email || '');
  const [company, setCompany] = useState(profile.company || profile.company_name || '');
  // Предпочтительный мессенджер грузоотправителя + ID (WeChat важен для Китая).
  const [messengerType, setMessengerType] = useState(profile.messenger_type || '');
  const [messengerId, setMessengerId] = useState(profile.messenger_id || '');
  const [messengerOpen, setMessengerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [phoneChangeOpen, setPhoneChangeOpen] = useState(false);
  const [phoneChangeCode, setPhoneChangeCode] = useState('');
  const [phoneChangePending, setPhoneChangePending] = useState(false);
  const [phoneChangeError, setPhoneChangeError] = useState('');
  const [phoneChangeMockCode, setPhoneChangeMockCode] = useState('');
  const [savedPhone, setSavedPhone] = useState(session?.user?.phone || '');

  // PR-D1: PRO-секция (только водитель). Минимальный набор по спеке
  // driver_onboarding §2/Экран 3 + загрузка документов в Supabase Storage
  // (через src/utils/proDocs.js).
  const [legalForm, setLegalForm] = useState(profile.legal_form || 'individual');
  const [chinaExp, setChinaExp] = useState(profile.china_experience_years != null ? String(profile.china_experience_years) : '');
  const [favBorders, setFavBorders] = useState(Array.isArray(profile.favorite_borders) ? profile.favorite_borders : []);
  const [emergency, setEmergency] = useState(profile.emergency_contact || '');
  // PRO-документы: URL'ы из Supabase Storage. Загрузка отдельная (не дожидаемся save).
  const [passportIntlUrl, setPassportIntlUrl] = useState(profile.passport_intl_url || null);
  const [tirUrl, setTirUrl] = useState(profile.tir_book_url || null);
  const [cmrUrl, setCmrUrl] = useState(profile.cmr_insurance_url || null);
  const [docUploading, setDocUploading] = useState(null); // 'passport_intl' | 'tir' | 'cmr' | null

  // PR-D1: на mount подтянуть PRO-поля с сервера. Если бэкенд ещё не
  // задеплоен с PRO-расширением — поля просто отсутствуют в ответе,
  // ничего не падает (UI остаётся с локальными значениями из store).
  useEffect(() => {
    if (addProfile) return undefined;
    let cancelled = false;
    (async () => {
      const data = await regAPI.profile();
      if (cancelled || !data) return;
      const restore = (key, setter, value) => {
        if (value != null && !editedFields.current.has(key)) setter(value);
      };
      const parts = String(data.name || '').trim().split(/\s+/);
      restore('firstName', setFirstName, parts[0] || '');
      restore('lastName', setLastName, parts.slice(1).join(' '));
      restore('city', setCity, data.city);
      restore('country', setCountry, data.country);
      restore('email', setEmail, data.contact_email);
      if (data.legal_form) restore('legalForm', setLegalForm, data.legal_form);
      if (data.phone && !editedFields.current.has('phone')) {
        setPhone(data.phone);
        setSavedPhone(data.phone);
      }
      if (data.china_experience_years != null) restore('chinaExp', setChinaExp, String(data.china_experience_years));
      restore('company', setCompany, data.company_name);
      restore('messengerType', setMessengerType, data.messenger_type);
      restore('messengerId', setMessengerId, data.messenger_id);
      if (Array.isArray(data.favorite_borders) && data.favorite_borders.length) setFavBorders(data.favorite_borders);
      restore('emergency', setEmergency, data.emergency_contact);
      if (data.passport_intl_url) setPassportIntlUrl(data.passport_intl_url);
      if (data.tir_book_url) setTirUrl(data.tir_book_url);
      if (data.cmr_insurance_url) setCmrUrl(data.cmr_insurance_url);
    })();
    return () => { cancelled = true; };
  }, [addProfile]);

  // Draft mode: автосохранение полей на каждом onChange. Восстанавливается
  // при mount, очищается после успешного save. URL'ы документов в драфт не
  // пишем — они хранятся уже в Supabase Storage и в локальном профиле.
  const draftKey = `edit_profile_${userId || 'guest'}_${role || 'na'}`;
  useDraft(
    draftKey,
    { firstName, lastName, city, country, email, company, messengerType, messengerId, legalForm, chinaExp, favBorders, emergency },
    { setFirstName: editField('firstName', setFirstName), setLastName: editField('lastName', setLastName), setCity: editField('city', setCity), setCountry: editField('country', setCountry), setEmail: editField('email', setEmail), setCompany: editField('company', setCompany), setMessengerType: editField('messengerType', setMessengerType), setMessengerId: editField('messengerId', setMessengerId), setLegalForm: editField('legalForm', setLegalForm), setChinaExp: editField('chinaExp', setChinaExp), setFavBorders: editField('favBorders', setFavBorders), setEmergency: editField('emergency', setEmergency) },
    { enabled: !saving },
  );

  const toggleBorder = (b) => {
    setFavBorders((prev) => prev.includes(b) ? prev.filter((x) => x !== b) : [...prev, b]);
  };

  const pickAndUploadDoc = async (kind) => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      toast(t('photo_permission_required') || 'Разрешите доступ к фото', 'warn');
      return;
    }
    const pick = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.85,
      allowsEditing: false,
    });
    if (pick.canceled || !pick.assets?.[0]) return;
    setDocUploading(kind);
    const res = await uploadProDoc({
      userId,
      kind,
      uri: pick.assets[0].uri,
    });
    setDocUploading(null);
    if (!res.ok) {
      toast(`⚠ ${res.detail || t('save_error')}`, 'error', 5000);
      return;
    }
    if (kind === 'passport_intl') setPassportIntlUrl(res.url);
    if (kind === 'tir')           setTirUrl(res.url);
    if (kind === 'cmr')           setCmrUrl(res.url);
    // Зеркалим в локальный store сразу — Profile сразу подхватит при focus
    saveRoleProfile(userId, role, { [res.field]: res.url });
    if (res.syncWarn) {
      // Файл улетел в Supabase, но PATCH в SQLite не дошёл (сеть на
      // трассе). URL и так публичен — следующий save профиля
      // дотолкает поле до бэка автоматом. Показываем мягкое
      // предупреждение, не пугаем пользователя ошибкой.
      toast('✓ ' + (t('saved_locally') || 'Сохранено локально'), 'warn', 2500);
    } else {
      toast('✓ ' + t('saveSettings'), 'success', 1500);
    }
  };

  const pickAvatar = async () => {
    // Stage 21: previously this swallowed permission denials and
    // any picker errors silently — the user tapped 📷 and nothing
    // happened. Now permission status is surfaced as a toast so
    // the user knows to grant access in system settings.
    try {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        toast(t('photo_permission_required') || 'Разрешите доступ к фото в настройках', 'warn');
        return;
      }
      const r = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        quality: 0.6,
        allowsEditing: true,
        aspect: [1, 1],
      });
      if (!r.canceled && r.assets?.[0]) {
        setAvatar(r.assets[0].uri);
      }
    } catch (e) {
      toast(t('photo_pick_failed') || 'Не удалось выбрать фото', 'error');
    }
  };

  const normalizePhone = (value) => String(value || '').replace(/[^\d+]/g, '');

  const persistProfile = async () => {
    const expectedToken = await regAPI.getToken();
    if (!expectedToken) return { ok: false, status: 401 };
    const revision = editRevision.current;
    const fullName = [firstName, lastName].map((value) => (value || '').trim()).filter(Boolean).join(' ');
    const chinaExpNum = parseInt(chinaExp, 10);
    const localProfile = {
      avatar_url: avatar,
      first_name: firstName.trim(),
      last_name: lastName.trim(),
      display_name: fullName,
      full_name: fullName,
      city,
      country,
      email: email.trim(),
      company: company.trim(),
      ...(!isDriver ? {
        company_name: company.trim(),
        messenger_type: messengerType,
        messenger_id: messengerId.trim(),
      } : {}),
      ...(isDriver ? {
        legal_form: legalForm,
        china_experience_years: Number.isFinite(chinaExpNum) ? chinaExpNum : null,
        favorite_borders: favBorders,
        emergency_contact: emergency.trim(),
      } : {}),
    };
    const payload = { name: fullName, city, country, contact_email: email.trim(), about: profile.bio || '' };
    if (isDriver) {
      payload.legal_form = legalForm;
      payload.china_experience_years = Number.isFinite(chinaExpNum) ? chinaExpNum : null;
      payload.favorite_borders = favBorders;
      payload.emergency_contact = emergency.trim();
      if (passportIntlUrl) payload.passport_intl_url = passportIntlUrl;
      if (tirUrl) payload.tir_book_url = tirUrl;
      if (cmrUrl) payload.cmr_insurance_url = cmrUrl;
    } else {
      payload.company_name = company.trim();
      payload.messenger_type = messengerType;
      payload.messenger_id = messengerId.trim();
    }
    const result = addProfile
      ? await regAPI.addProfile(role, { expectedToken, profile: payload })
      : await regAPI.updateProfile(payload, { expectedToken });
    if (await regAPI.getToken() !== expectedToken) return { ok: false, sessionChanged: true };
    if (result?.ok && revision !== editRevision.current) return { ok: false, changedDuringSave: true };
    if (result?.ok) saveRoleProfile(userId, role, localProfile);
    return { ...result, expectedToken };
  };

  const requestPhoneChange = async () => {
    const nextPhone = phone.trim();
    if (!nextPhone || normalizePhone(nextPhone) === normalizePhone(savedPhone)) return false;
    setPhoneChangePending(true);
    setPhoneChangeError('');
    const result = await regAPI.requestPhoneChange(nextPhone);
    setPhoneChangePending(false);
    if (!result.ok) {
      setPhoneChangeError(result.detail?.message || result.detail || 'Не удалось отправить код');
      return false;
    }
    setPhoneChangeMockCode(result.code || '');
    setPhoneChangeCode('');
    setPhoneChangeOpen(true);
    return true;
  };

  const confirmPhoneChange = async () => {
    if (phoneChangePending || phoneChangeCode.trim().length !== 4) return;
    setPhoneChangePending(true);
    setPhoneChangeError('');
    const result = await regAPI.confirmPhoneChange(phone.trim(), phoneChangeCode.trim());
    if (!result.ok) {
      setPhoneChangePending(false);
      setPhoneChangeError(result.detail?.message || result.detail || 'Неверный или истёкший код');
      return;
    }
    // The new number becomes visible only after the server confirms it.
    setSavedPhone(phone.trim());
    saveProfile(userId, { phone: phone.trim() });
    setPhoneChangeOpen(false);
    setPhoneChangePending(false);
    setPhoneChangeCode('');
    setPhoneChangeMockCode('');
    try { await refreshLevel?.(); } catch {}
    await finishSave(true);
  };

  const finishSave = async (phoneConfirmed = false) => {
    try {
      const result = await persistProfile();
      if (!result?.ok) {
        toast(result?.status === 401 ? t('session_expired') : result?.networkError ? t('no_connection') : t('save_error'), 'error');
        return false;
      }
      if (addProfile) {
        const expectedToken = result.expectedToken;
        if (!expectedToken || await regAPI.getToken() !== expectedToken) return false;
        const switched = await switchRole(role, { expectedToken });
        if (!switched?.ok) {
          try { await refreshLevel?.(); } catch {}
          const savedButNotSwitched = {
            RU: 'Профиль сохранён. Не удалось переключиться — вернитесь в профиль и повторите.',
            KK: 'Профиль сақталды. Ауыстыру мүмкін болмады — профильге оралып, қайталаңыз.',
            ZH: '资料已保存，但切换失败。请返回资料页重试。',
            EN: 'Profile saved, but switching failed. Return to your profile and retry.',
            TR: 'Profil kaydedildi, ancak geçiş başarısız. Profilinize dönüp tekrar deneyin.',
            UZ: 'Profil saqlandi, ammo almashtirib bo‘lmadi. Profilga qaytib, yana urinib ko‘ring.',
            KY: 'Профиль сакталды, бирок алмашкан жок. Профильге кайтып, кайра аракет кылыңыз.',
            TG: 'Профил сабт шуд, вале иваз нашуд. Ба профил баргашта, дубора кӯшиш кунед.',
            BE: 'Профіль захаваны, але пераключэнне не ўдалося. Вярніцеся ў профіль і паўтарыце.',
          };
          toast(savedButNotSwitched[lang] || savedButNotSwitched.EN, 'error');
          return false;
        }
        if (await regAPI.getToken() !== expectedToken) return false;
        await clearDraft(draftKey);
        navigation.reset({ index: 0, routes: [{ name: 'Main', params: { role } }] });
        return true;
      }
      await clearDraft(draftKey);
      toast('✓ ' + t('saveSettings'), 'success');
      navigation.goBack();
      return phoneConfirmed;
    } catch {
      toast(t('no_connection'), 'error');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    if (saving) return;
    if (normalizePhone(phone) !== normalizePhone(savedPhone)) {
      const requested = await requestPhoneChange();
      if (requested) return;
      return;
    }
    setSaving(true);
    await finishSave();
  };

  // App Store Guideline 5.1.1(v): удаление аккаунта из приложения.
  // Кросс-платформенное подтверждение: Alert на native, window.confirm на
  // web (Alert.alert с кнопками не работает в react-native-web).
  const doDeleteAccount = async () => {
    if (deleting) return;
    setDeleting(true);
    const res = await regAPI.deleteAccount();
    setDeleting(false);
    if (res.ok) {
      toast('✓ ' + (t('delete_account_done') || 'Аккаунт удалён'), 'success', 2000);
      try { await signOut(); } catch {}
    } else {
      toast('⚠ ' + (res.detail || t('save_error') || 'Ошибка'), 'error', 4000);
    }
  };

  const confirmDeleteAccount = async () => {
    const ok = await askConfirm(t('delete_account_title'), t('delete_account_confirm'), t('delete_account_btn'), true);
    if (ok) doDeleteAccount();
  };

  return (
    <Screen ceramic={!isDriver}>
      <BrandHeader ceramic={!isDriver} onBack={() => navigation.goBack()} accent={accent.main} compact />
      <View style={s.helpRow}>
        <HelpButton accent={accent.main} />
      </View>

      <Text style={s.title}>
        {isDriver ? t('profile_setup_driver_title') : t('profile_setup_client_title')}
      </Text>
      <Text style={s.subtitle}>
        {isDriver ? t('profile_setup_driver_subtitle') : t('profile_setup_client_subtitle')}
      </Text>

      <View style={s.avatarWrap}>
        <TouchableOpacity onPress={pickAvatar} activeOpacity={0.85}>
          {avatar ? (
            <Image source={{ uri: avatar }} style={[s.avatar, { borderColor: accent.main }]} />
          ) : (
            <View style={[s.avatar, { borderColor: accent.main, backgroundColor: accent.soft }]}>
              <Feather name="user" size={32} color={accent.main} />
            </View>
          )}
          <View style={[s.cameraBadge, { backgroundColor: accent.main }]}>
            <Feather name="camera" size={13} color={v1.text} />
          </View>
        </TouchableOpacity>
        <Text style={[s.avatarHint, { color: accent.main }]}>{t('profile_setup_add_photo')}</Text>
      </View>

      <Field ceramic={!isDriver} featherIcon="user" label={t('signup_field_first_name')} value={firstName} onChangeText={editField('firstName', setFirstName)} placeholder={t('signup_field_first_name')} />
      <Field ceramic={!isDriver} featherIcon="user" label={t('signup_field_last_name')} value={lastName} onChangeText={editField('lastName', setLastName)} placeholder={t('signup_field_last_name')} />
      <Field
        ceramic={!isDriver}
        featherIcon="phone"
        label={t('signup_field_phone')}
        value={phone}
        onChangeText={editField('phone', setPhone)}
        keyboardType="phone-pad"
        helper={t('phone_v2_send_hint') || t('reg_phone_hint')}
        error={phoneChangeError || undefined}
      />
      <Field ceramic={!isDriver}
        featherIcon="globe"
        label={t('signup_field_country')}
        variant="dropdown"
        value={country}
        onPress={() => navigation.navigate('CountryPicker', { onSelect: (selected) => editField('country', setCountry)(selected.name) })}
      />
      <Field ceramic={!isDriver}
        featherIcon="map-pin"
        label={t('signup_field_city')}
        value={city}
        onChangeText={editField('city', setCity)}
        placeholder={t('signup_city_pick')}
      />
      {!isDriver ? (
        <>
          <Field ceramic={!isDriver}
            featherIcon="briefcase"
            label={t('signup_field_company')}
            placeholder={t('signup_field_company_optional')}
            value={company}
            onChangeText={editField('company', setCompany)}
          />
        </>
      ) : null}
      <Field ceramic={!isDriver}
        featherIcon="mail"
        label={t('signup_field_email_optional')}
        value={email}
        onChangeText={editField('email', setEmail)}
        placeholder="email@example.com"
        keyboardType="email-address"
        autoCapitalize="none"
      />

      {/* Связь (грузоотправитель): предпочтительный мессенджер + ID. WeChat важен
          для Китая — показываем в списке первым. Опционально. */}
      {!isDriver ? (
        <View style={s.proSection}>
          <Text style={s.proSectionTitle}>{t('contact_section')}</Text>
          <Text style={[v1Typography.small, { color: v1.textMuted, marginBottom: 6, marginLeft: 4 }]}>
            {t('messenger_pref')}
          </Text>
          <TouchableOpacity
            style={[s.messengerSelector, { backgroundColor: v1.surface, borderColor: v1.border }]}
            onPress={() => setMessengerOpen(true)}
            testID="messenger-selector"
          >
            <Feather name="message-circle" size={18} color={v1.textMuted} />
            <Text style={[s.messengerSelectorText, { color: messengerType ? v1.text : v1.textMuted }]}>
              {MESSENGERS.find((item) => item.k === messengerType)?.label || t('messenger_pref')}
            </Text>
            <Feather name="chevron-down" size={17} color={v1.textMuted} />
          </TouchableOpacity>
          <BottomSheet visible={messengerOpen} onClose={() => setMessengerOpen(false)} title={t('messenger_pref')}>
            {MESSENGERS.map((messenger) => (
              <TouchableOpacity
                key={messenger.k}
                style={[s.messengerOption, { borderColor: v1.border, backgroundColor: messengerType === messenger.k ? v1.surfaceMuted : v1.surface }]}
                onPress={() => { editField('messengerType', setMessengerType)(messenger.k); setMessengerOpen(false); }}
              >
                <Feather name={messenger.icon} size={18} color={v1.textMuted} />
                <Text style={[s.messengerOptionText, { color: v1.text }]}>{messenger.label}</Text>
                {messengerType === messenger.k ? <Feather name="check" size={18} color={accent.main} /> : null}
              </TouchableOpacity>
            ))}
          </BottomSheet>
          {messengerType ? (
            <View style={{ marginTop: 8 }}>
              <Field ceramic={!isDriver}
                featherIcon="at-sign"
                label={t('messenger_id_label')}
                placeholder={t('messenger_id_ph')}
                value={messengerId}
                onChangeText={editField('messengerId', setMessengerId)}
                autoCapitalize="none"
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {/* PR-D1: PRO-секция — расширенный профиль водителя. Скрыта для клиента.
          Категории по спеке driver_onboarding.md §2 Экран 3:
          ① Юр. статус (Radio), ② Опыт с Китаем (число), ③ Любимые
          погранпереходы (chips multi-select), ④ Экстренный контакт.
          Документы PRO (TIR/CMR/загранпаспорт) обрабатываются в RegScreen
          step 3 через OCR — не дублируем здесь. */}
      {isDriver ? (
        <View style={s.proSection}>
          <Text style={s.proSectionTitle}>{t('pro_section_legal')}</Text>
          {[
            { k: 'individual', label: t('pro_legal_individual') },
            { k: 'ip',         label: t('pro_legal_ip') },
            { k: 'too',        label: t('pro_legal_too') },
          ].map((opt) => {
            const checked = legalForm === opt.k;
            return (
              <TouchableOpacity key={opt.k} style={s.radioRow} onPress={() => editField('legalForm', setLegalForm)(opt.k)} activeOpacity={0.7}>
                <View style={[s.radioDot, { borderColor: checked ? accent.main : v1.border }]}>
                  {checked ? <View style={[s.radioInner, { backgroundColor: accent.main }]} /> : null}
                </View>
                <Text style={s.radioLabel}>{opt.label}</Text>
              </TouchableOpacity>
            );
          })}

          <Text style={s.proSectionTitle}>{t('pro_section_routes')}</Text>
          <Field ceramic={!isDriver}
            featherIcon="map"
            label={t('pro_field_china_experience')}
            value={chinaExp}
            onChangeText={(v) => editField('chinaExp', setChinaExp)(v.replace(/\D/g, '').slice(0, 2))}
            placeholder="5"
            keyboardType="number-pad"
          />
          <View style={{ marginBottom: v1Spacing.sm }}>
            <Text style={[v1Typography.small, { color: v1.textMuted, marginBottom: 6, marginLeft: 4 }]}>
              {t('pro_field_favorite_borders')}
            </Text>
            <View style={s.bordersWrap}>
              {BORDERS.map((b) => {
                const active = favBorders.includes(b);
                return (
                  <TouchableOpacity
                    key={b}
                    style={[s.borderChip, {
                      backgroundColor: active ? accent.soft : v1.bg,
                      borderColor: active ? accent.main : v1.border,
                    }]}
                    onPress={() => toggleBorder(b)}
                    activeOpacity={0.7}
                  >
                    <Text style={[s.borderChipText, { color: active ? accent.main : v1.textMuted }]}>{localizePlace(b, lang)}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          <Text style={s.proSectionTitle}>{t('pro_section_emergency')}</Text>
          <Field ceramic={!isDriver}
            featherIcon="alert-triangle"
            label={t('pro_field_emergency_contact')}
            value={emergency}
            onChangeText={editField('emergency', setEmergency)}
            placeholder="+7 777 ___ __ __"
            keyboardType="phone-pad"
            helper={t('pro_field_emergency_hint')}
          />

          {/* PR-D1: PRO-документы. Заливаются напрямую в Supabase Storage
              (bucket pro-documents), URL пишется в профиль через PATCH /users/me.
              Файлы видны сразу после загрузки — отдельный save не нужен. */}
          <Text style={s.proSectionTitle}>{t('pro_section_international')}</Text>
          {[
            { kind: 'passport_intl', icon: '🌍', label: t('pro_field_passport_intl'), url: passportIntlUrl },
            { kind: 'tir',           icon: '🚦', label: t('pro_field_tir'),           url: tirUrl },
            { kind: 'cmr',           icon: '📑', label: t('pro_field_cmr'),           url: cmrUrl },
          ].map((doc) => {
            const uploading = docUploading === doc.kind;
            const done = !!doc.url;
            return (
              <TouchableOpacity
                key={doc.kind}
                style={[s.docRow, {
                  backgroundColor: v1.bg,
                  borderColor: done ? '#168759' : v1.border,
                }]}
                onPress={() => !uploading && pickAndUploadDoc(doc.kind)}
                activeOpacity={0.85}
                disabled={uploading}
              >
                {done ? (
                  <Image source={{ uri: doc.url }} style={s.docThumb} />
                ) : (
                  <View style={s.docPlaceholder}>
                    <Text style={{ fontSize: 22 }}>{doc.icon}</Text>
                  </View>
                )}
                <View style={{ flex: 1 }}>
                  <Text style={[s.docRowLabel, { color: v1.text }]}>{doc.label}</Text>
                  <Text style={[s.docRowStatus, { color: done ? '#168759' : v1.textMuted }]}>
                    {uploading
                      ? '☁️ ' + (t('reg_uploading_short') || 'Загрузка...')
                      : done
                        ? '✓ ' + (t('reg_selfie_done') || 'Загружено')
                        : (t('reg_doc_format_hint') || 'JPG / PNG, до 5 МБ')}
                  </Text>
                </View>
                {uploading ? <ActivityIndicator color={accent.main} /> : null}
              </TouchableOpacity>
            );
          })}
        </View>
      ) : null}

      <View style={[s.infoBox, { backgroundColor: accent.soft, borderColor: accent.main }]}>
        <Text style={[s.infoText, { color: accent.main }]} numberOfLines={2}>
          {isDriver ? `🛡  ${t('profile_setup_info_driver')}` : `🛡  ${t('profile_setup_info_client')}`}
        </Text>
      </View>

      <PrimaryButton ceramic={!isDriver}
        label={t('profile_setup_save')}
        onPress={save}
        loading={saving}
        accent={accentKey}
        testID="profile-save"
        style={{ marginTop: v1Spacing.sm }}
      />

      <BottomSheet
        visible={phoneChangeOpen}
        onClose={() => {
          setPhoneChangeOpen(false);
          setPhone(savedPhone);
          setPhoneChangeCode('');
          setPhoneChangeError('');
          setPhoneChangeMockCode('');
        }}
        title="Подтвердите новый номер"
        scroll={false}
        footer={(
          <PrimaryButton
            ceramic={!isDriver}
            label={t('reg_confirm_btn') || 'Подтвердить'}
            onPress={confirmPhoneChange}
            loading={phoneChangePending}
            disabled={phoneChangeCode.trim().length !== 4}
            accent={accentKey}
            testID="phone-change-confirm"
          />
        )}
      >
        <Text style={{ color: v1.textMuted, marginBottom: 10 }}>
          Код отправлен на новый номер. Старый номер останется активным до подтверждения.
        </Text>
        <Field
          ceramic={!isDriver}
          featherIcon="shield"
          label="Код подтверждения"
          value={phoneChangeCode}
          onChangeText={(value) => setPhoneChangeCode(value.replace(/\D/g, '').slice(0, 4))}
          keyboardType="number-pad"
          placeholder="0000"
          maxLength={4}
          testID="phone-change-code"
          error={phoneChangeError}
        />
        {phoneChangeMockCode ? (
          <Text testID="phone-change-mock-code" style={{ color: v1.textMuted, fontSize: 12 }}>
            {t('reg_mock_label') || 'Код для тестового режима'}: {phoneChangeMockCode}
          </Text>
        ) : null}
        <TouchableOpacity
          onPress={() => {
            setPhoneChangeOpen(false);
            setPhone(savedPhone);
            setPhoneChangeCode('');
            setPhoneChangeError('');
            setPhoneChangeMockCode('');
          }}
          style={s.skipRow}
          testID="phone-change-cancel"
        >
          <Text style={[s.skipText, { color: accent.main }]}>{t('cancel') || 'Отмена'}</Text>
        </TouchableOpacity>
      </BottomSheet>

      <TouchableOpacity onPress={() => navigation.goBack()} style={s.skipRow} activeOpacity={0.7}>
        <Text style={[s.skipText, { color: accent.main }]}>{t('profile_setup_skip')}</Text>
      </TouchableOpacity>

      {/* App Store 5.1.1(v): удаление аккаунта прямо в приложении. */}
      <TouchableOpacity
        onPress={confirmDeleteAccount}
        style={s.deleteRow}
        activeOpacity={0.7}
        disabled={deleting}
        testID="delete-account-btn"
      >
        {deleting ? (
          <ActivityIndicator color="#EF4444" />
        ) : (
          <Text style={s.deleteText}>{t('delete_account_action') || 'Удалить аккаунт'}</Text>
        )}
      </TouchableOpacity>
      <AppConfirmModal visible={!!confirmDialog} title={confirmDialog?.title} message={confirmDialog?.message} cancelLabel={t('cancel')} confirmLabel={confirmDialog?.confirmLabel || t('confirm')} destructive={!!confirmDialog?.destructive} onCancel={() => settleConfirm(false)} onConfirm={() => settleConfirm(true)} testID="edit-profile-confirm-modal" />
    </Screen>
  );
}
