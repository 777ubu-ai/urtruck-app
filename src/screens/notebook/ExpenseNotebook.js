import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Image,
  KeyboardAvoidingView,
  Keyboard,
  Modal,
  useWindowDimensions,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import Feather from '@expo/vector-icons/Feather';
import * as Clipboard from 'expo-clipboard';
import * as Picker from 'expo-image-picker';
import * as Manipulator from 'expo-image-manipulator';
import { useAuth } from '../../utils/AuthContext';
import { useI18n } from '../../utils/useI18n';
import { LIGHT } from '../../theme/designV1Palette';
import { notebookCopy } from '../../utils/expenseWorkspaceCopy';
import { notebookAPI } from '../../utils/expenseWorkspaceAPI';
import { durableStorage, storage } from '../../utils/storage';
import { API_BASE } from '../../config/env';
import {
  EXPENSE_CURRENCIES,
  localExpenseDate,
  newExpenseClientId,
  parseExpenseAmount,
} from '../../utils/expenseModel';
import AppConfirmModal from '../../components/ui/AppConfirmModal';
import { useToast } from '../../components/Toast';
import {
  addPending,
  bookTitle,
  decimalAmount,
  categories,
  cat,
  types,
  routeLabel,
  money,
  total,
  report,
  exportBody,
  message,
  repository,
} from './model';
import { saveFile, shareText } from './files';

const Stack = createNativeStackNavigator();
const notebookColors = { ...LIGHT, bg: '#F4F0E8', text: '#183C3D' };
const Book = createContext(null);
const useBook = () => useContext(Book);
const icons = {
  fuel: 'droplet',
  border: 'flag',
  repair: 'tool',
  warehouse: 'archive',
  parking: 'map-pin',
  other: 'more-horizontal',
};
const dataUri = (r) => 'data:' + r.mime + ';base64,' + r.data;
const displayMoney = (value) => value.replace(/\.00 KZT/g, ' ₸').replace(/ KZT/g, ' ₸');

export default function ExpenseNotebook({ navigation }) {
  const user = useAuth().session?.user;
  if (!user?.id || !['driver', 'client'].includes(user.role)) return null;
  const scope = JSON.stringify(['notebook', API_BASE, user.id, user.role]);
  return <AccountBook key={scope} parent={navigation} scope={scope} id={user.id} role={user.role} />;
}
function AccountBook({ scope, id, role, parent }) {
  const { lang } = useI18n();
  const c = notebookCopy(lang);
  const colors = notebookColors;
  const s = useMemo(() => styles(colors), [colors]);
  const api = useMemo(() => notebookAPI({ id, role }), [id, role]);
  const repo = useMemo(() => repository(durableStorage, scope, api), [scope, api]);
  const [state, setState] = useState(null);
  const [currency, setCurrency] = useState(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true),
    lock = useRef(false),
    privateRef = useRef(false);
  const privacy = useCallback((value) => {
    privateRef.current = value;
    setHidden(value);
  }, []);
  const remember = (value) => {
    setCurrency(value);
    storage.set(scope + ':currency', value);
  };
  const enqueue = async (tripId, body) => {
    await repo.enqueue(tripId, body);
    if (alive.current)
      setState((prev) => ({
        ...prev,
        trips: addPending(prev.trips, tripId, body),
        pending: (prev.pending || 0) + 1,
      }));
  };
  const sync = useCallback(async () => {
    try {
      const next = await repo.sync();
      if (alive.current) setState(next);
      return next;
    } catch {
      if (alive.current) setState({ trips: [], failure: 'disk', online: false });
      return null;
    }
  }, [repo]);
  const run = useCallback(async (task) => {
    if (lock.current || !alive.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await task();
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }, []);
  const refresh = useCallback(() => run(sync), [run, sync]);
  useEffect(() => {
    alive.current = true;
    storage.get(scope + ':currency').then((v) => {
      if (alive.current && EXPENSE_CURRENCIES.includes(v)) setCurrency((prev) => prev || v);
    });
    refresh();
    const focus = parent.addListener('focus', refresh);
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') refresh();
      else if (next === 'background') privacy(true);
    });
    return () => {
      alive.current = false;
      focus();
      sub.remove();
    };
  }, [privacy, refresh, scope, parent]);
  useEffect(() => {
    if (!state?.pending && !state?.fleet?.positions?.length && state?.failure !== 0) return;
    const timer = setInterval(refresh, 20000);
    return () => clearInterval(timer);
  }, [refresh, state]);
  const value = {
    id,
    role,
    s,
    c,
    api,
    state,
    currency,
    remember,
    hidden,
    privacy,
    privateRef,
    alive,
    busy,
    run,
    sync,
    refresh,
    enqueue,
    colors,
  };
  return (
    <Book.Provider value={value}>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="TripNotebookList" component={TripNotebookListScreen} />
        <Stack.Screen name="NotebookFleet" component={FleetScreen} options={{ presentation: 'modal' }} />
        <Stack.Screen name="TripLedger" component={TripLedgerScreen} />
        <Stack.Screen name="AddExpense" component={AddExpenseScreen} />
        <Stack.Screen name="ExpenseReport" component={ExpenseReportScreen} />
        <Stack.Screen name="CreateNotebookTrip" component={CreateTripScreen} />
      </Stack.Navigator>
    </Book.Provider>
  );
}

function Action({ label, icon, onPress, primary, disabled, id, compact, selected, header }) {
  const { s, colors } = useBook();
  return (
    <Pressable
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, selected: !!selected }}
      disabled={disabled}
      onPress={onPress}
      style={[s.action, primary && s.primary, compact && s.compact, header && s.headerAction, selected && s.selected, disabled && s.dim]}
    >
      {icon && <Feather name={icon} size={18} color={primary || selected ? 'white' : colors.driver} />}
      {!compact && <Text style={[s.actionText, header && s.headerText, (primary || selected) && s.white]}>{label}</Text>}
    </Pressable>
  );
}
function Privacy() {
  const { c, hidden, privacy } = useBook();
  return (
    <Action
      id="notebook-privacy"
      compact
      label={hidden ? c.show : c.hide}
      icon={hidden ? 'eye' : 'eye-off'}
      onPress={() => privacy(!hidden)}
    />
  );
}
function Page({ navigation, title, subtitle, right, children, footer, error, form, compact, close, smallTitle }) {
  const { s, c, state, refresh, busy } = useBook();
  const failure = state?.failure;
  const { width, fontScale } = useWindowDimensions();
  const [overflow, setOverflow] = useState(false);
  const sizes = useRef({});
  const measure =
    (key) =>
    ({ nativeEvent: { layout } }) => {
      sizes.current[key] = layout.height;
      const { available, needed } = sizes.current;
      if (available > 0 && needed > available + 1) setOverflow(true);
    };
  const fixed = compact && width >= 350 && fontScale <= 1.15 && !overflow;
  return (
    <SafeAreaView style={s.safe}>
      <KeyboardAvoidingView style={s.grow} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={s.header}>
          <Action label={close ? c.close : c.back} compact icon={close ? 'x' : 'arrow-left'} onPress={() => navigation.goBack()} />
          <View style={s.grow}>
            <Text style={[s.title, smallTitle && s.smallTitle]}>{title}</Text>
            {!!subtitle && <Text style={s.meta}>{subtitle}</Text>}
          </View>
          {right}
        </View>
        {!state ? (
          <ActivityIndicator />
        ) : (
          <>
            {(failure != null || state.pending > 0) && (
              <View style={s.notice}>
                <Text style={s.status} accessibilityLiveRegion="polite">
                  {[
                    failure != null && (failure === 'disk' ? c.disk : message(c, failure)),
                    state.pending > 0 && c.queued + ' · ' + state.pending,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
                <Action compact label={c.retry} icon="refresh-cw" disabled={busy} onPress={refresh} />
              </View>
            )}
            {fixed ? (
              <View testID="book-fixed-form" style={s.grow} onLayout={measure('available')}>
                <View testID="book-form-content" style={s.form} onLayout={measure('needed')}>
                  {children}
                </View>
              </View>
            ) : (
              <ScrollView
                testID={compact ? 'book-small-form' : undefined}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={form ? s.form : s.body}
              >
                {children}
              </ScrollView>
            )}
            {!!error && (
              <Text accessibilityRole="alert" style={s.alert}>
                {error}
              </Text>
            )}
            {!!footer && <View style={s.footer}>{footer}</View>}
          </>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
function Field({ label, value, onChangeText, ...props }) {
  const { s, colors } = useBook();
  return (
    <TextInput
      accessibilityLabel={label}
      placeholder={label}
      placeholderTextColor={colors.textMuted}
      value={value}
      onChangeText={onChangeText}
      style={s.input}
      {...props}
    />
  );
}
function Currency({ value, change }) {
  const { s, c } = useBook();
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Action
        label={value}
        id="book-currency"
        icon="chevron-down"
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
        }}
      />
      {open && (
        <Modal transparent visible animationType="fade" onRequestClose={() => setOpen(false)}>
          <SafeAreaView style={s.shade}>
            <View style={s.currencySheet} accessibilityViewIsModal>
              <View style={s.between}>
                <Text style={s.title}>{c.currency}</Text>
                <Action compact label={c.close} icon="x" onPress={() => setOpen(false)} />
              </View>
              <ScrollView style={s.currencyOptions} keyboardShouldPersistTaps="handled">
                {EXPENSE_CURRENCIES.map((k) => (
                  <Pressable
                    key={k}
                    testID={'book-currency-' + k}
                    accessibilityRole="button"
                    accessibilityState={{ selected: k === value }}
                    style={s.currencyOption}
                    onPress={() => {
                      change(k);
                      setOpen(false);
                    }}
                  >
                    <Text style={s.label}>{k}</Text>
                    {k === value && <Feather name="check" size={18} color="#106B4A" />}
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          </SafeAreaView>
        </Modal>
      )}
    </View>
  );
}
function Totals({ trips, fleet }) {
  const { s, c, hidden } = useBook();
  const entries = trips.flatMap((t) => t.entries);
  return (
    <View style={s.hero}>
      <View style={s.between}>
        <Text style={s.caption}>
          {fleet ? c.fleetTotal : c.totalExpenses} · {entries.length}
        </Text>
        <Privacy />
      </View>
      <Text style={s.big}>{hidden ? '••••' : displayMoney(total(entries, trips[0]?.currency))}</Text>
    </View>
  );
}
function TripNotebookListScreen({ navigation }) {
  const { s, c, hidden, state } = useBook();
  const [archive, setArchive] = useState(false);
  const trips = state?.trips || [];
  const hasArchive = trips.some((t) => t.archived);
  const visible = trips.filter((t) => !!t.archived === (hasArchive && archive));
  const fleet = visible.filter((t) => t.aggregate);
  const add = (
    <Action
      primary
      id="book-add-trip"
      label={c.addVehicle}
      onPress={() => navigation.navigate('CreateNotebookTrip')}
    />
  );
  return (
    <Page
      navigation={navigation}
      title={c.notebook}
      smallTitle
      right={!!trips.length && (
        <Action header primary id="book-add-trip" label={c.addVehicle} onPress={() => navigation.navigate('CreateNotebookTrip')} />
      )}
    >
      {!trips.length ? (
        state?.online && (
          <View style={s.empty}>
            <Text style={s.title}>{c.noTrips}</Text>
            {add}
          </View>
        )
      ) : (
        <>
          {hasArchive && (
            <View style={s.row}>
              {[false, true].map((v) => (
                <Action
                  key={String(v)}
                  label={v ? c.archive : c.active}
                  selected={archive === v}
                  onPress={() => setArchive(v)}
                />
              ))}
            </View>
          )}
          {!visible.length && <Text style={s.meta}>{c.noRecords}</Text>}
          {visible.map((t, index) => (
            <Pressable
              accessibilityRole="button"
              testID={'book-trip-' + t.id}
              style={[s.card, index === 0 && s.featureCard]}
              key={t.id}
              onPress={() => navigation.navigate('TripLedger', { id: t.id })}
            >
              <Text style={s.cardTitle}>{bookTitle(t, c)}</Text>
              <Text style={s.meta}>{[c[t.vehicle_type], routeLabel(t, c)].filter(Boolean).join(' · ')}</Text>
              <Text style={s.amount}>{hidden ? '••••' : displayMoney(total(t.entries, t.currency))}</Text>
              <View style={s.between}>
                <View style={s.badge}><Text style={s.badgeText}>{t.archived ? c.archive : c.activeTrip}</Text></View>
                <Text style={s.meta}>
                  {c.records} · {t.entries.length}
                </Text>
              </View>
            </Pressable>
          ))}
          {fleet.length > 0 && (
            <>
              <Totals trips={fleet} fleet />
              <Action
                label={c.shareReport}
                icon="share-2"
                onPress={() => navigation.navigate('ExpenseReport', { archive: hasArchive && archive })}
              />
            </>
          )}
          {!fleet.length && <Privacy />}
        </>
      )}
      <View style={s.links}>
        <Pressable
          testID="book-fleet"
          accessibilityRole="button"
          style={s.link}
          onPress={() => navigation.navigate('NotebookFleet')}
        >
          <Text style={s.actionText}>{c.fleetTools}</Text>
        </Pressable>
        <Pressable
          testID="book-advanced"
          accessibilityRole="button"
          style={s.link}
          onPress={() => navigation.navigate('AdvancedFinance')}
        >
          <Text style={s.actionText}>{c.advanced}</Text>
        </Pressable>
      </View>
    </Page>
  );
}
function TripLedgerScreen({ navigation, route }) {
  const { s, c, state, hidden, api, run, busy, sync, alive, privateRef } = useBook();
  const [selected, select] = useState(null),
    [confirm, setConfirm] = useState(false),
    [error, setError] = useState(''),
    [photo, setPhoto] = useState(null);
  const t = state?.trips.find((x) => x.id === route.params.id);
  const e = t?.entries.find((x) => x.id === selected);
  useEffect(() => {
    if (hidden) {
      select(null);
      setPhoto(null);
      setConfirm(false);
    }
  }, [hidden]);
  if (!t) return <Page navigation={navigation} title={c.unavailable} />;
  const change = (fn) =>
    run(async () => {
      setConfirm(false);
      const result = await fn();
      setError(result.ok ? '' : message(c, result.status));
      if (result.ok) {
        select(null);
        setPhoto(null);
      }
      await sync();
    });
  const view = () =>
    run(async () => {
      const r = await api.receipt(t.id, e.id);
      if (!alive.current || privateRef.current || !navigation.isFocused()) return;
      if (r.ok) setPhoto({ id: e.id, version: e.version, uri: dataUri(r) });
      else setError(c.photoError);
    });
  return (
    <Page
      navigation={navigation}
      title={bookTitle(t, c)}
      subtitle={routeLabel(t, c)}
      error={error}
      footer={
        !t.archived &&
        !t.unplaced && (
          <Action
            primary
            label={c.record}
            id="book-record"
            icon="plus"
            onPress={() => navigation.navigate('AddExpense', { id: t.id })}
          />
        )
      }
    >
      <Action
        id="book-export"
        icon="share-2"
        label={c.shareReport}
        onPress={() => navigation.navigate('ExpenseReport', { id: t.id })}
      />
      <Totals trips={[t]} />
      {!t.entries.length ? (
        <Text style={s.meta}>{c.noRecords}</Text>
      ) : (
        <View style={s.card}>
          {t.entries.map((item) => (
            <View key={item.id} style={s.entry}>
              <Pressable
                accessibilityRole="button"
                testID={'book-entry-' + item.id}
                disabled={hidden || item.pending || busy}
                style={s.between}
                onPress={() => {
                  select(selected === item.id ? null : item.id);
                  setPhoto(null);
                  setError('');
                }}
              >
                <View style={s.entryMain}>
                  <View style={s.categoryIcon}>
                    <Feather name={icons[item.category] || 'file-text'} size={19} color="#106B4A" />
                  </View>
                  <View style={s.grow}>
                    <Text style={s.label}>{cat(c, item.category)}</Text>
                    {!!item.description && !hidden && <Text style={s.text}>{item.description}</Text>}
                    <Text style={s.meta}>
                      {item.spent_on}
                      {item.has_receipt ? ' · ' + c.receipt : ''}
                    </Text>
                    {item.settles_obligation && <Text style={s.meta}>{c.settleObligation}</Text>}
                    {item.pending && <Text style={s.status}>{c.queued}</Text>}
                  </View>
                </View>
                <Text style={s.amount}>{hidden ? '••••' : displayMoney(money(item.amount_minor, item.currency))}</Text>
              </Pressable>
              {!hidden && e === item && (
                <>
                  <View style={s.row}>
                    {e.has_receipt && <Action label={c.viewPhoto} icon="image" onPress={view} />}
                    {!!e.advanced_mode && (
                      <Action
                        id="book-entry-advanced"
                        label={c.advanced}
                        onPress={() =>
                          navigation.navigate('AdvancedFinance', {
                            expenseMode: e.advanced_mode,
                            spentOn: e.spent_on,
                          })
                        }
                      />
                    )}
                    {!!e.editable && (
                      <>
                        <Action
                          label={c.edit}
                          onPress={() => navigation.navigate('AddExpense', { id: t.id, entry: e.id })}
                        />
                        <Action label={c.remove} onPress={() => setConfirm(true)} />
                      </>
                    )}
                  </View>
                  {photo?.id === item.id && photo.version === item.version && (
                    <Image style={s.photo} resizeMode="contain" source={{ uri: photo.uri }} />
                  )}
                </>
              )}
            </View>
          ))}
        </View>
      )}
      {t.own && !!t.vehicle_type && (
        <Action
          label={t.archived ? c.restore : c.archive}
          icon="archive"
          disabled={busy || t.entries.some((i) => i.pending)}
          onPress={() => change(() => api.archive(t.id, !t.archived))}
        />
      )}
      <AppConfirmModal
        visible={confirm && !!e && !hidden}
        title={c.confirmRemove}
        destructive
        cancelLabel={c.cancel}
        confirmLabel={c.remove}
        onCancel={() => setConfirm(false)}
        onConfirm={() => change(() => api.remove(t.id, e))}
      />
    </Page>
  );
}

function FleetScreen({ navigation }) {
  const { s, c, api, id, role, state, busy, run, sync, alive, refresh } = useBook();
  const fleet = state?.fleet;
  const [target, setTarget] = useState('');
  const [position, setPosition] = useState('driver');
  const [code, setCode] = useState('');
  const [issued, setIssued] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const names = {
    owner: c.owner,
    accountant: c.accountant,
    driver: c.modeDriver,
    dispatcher: c.dispatcher,
    forwarder: c.modeForwarder,
  };
  const action = (fn, done) =>
    run(async () => {
      setError('');
      setCopied('');
      const result = await fn();
      if (!alive.current) return;
      if (result.ok) done?.(result);
      else
        setError(
          result.detail === 'fleet_invite_invalid'
            ? c.invalidCode
            : result.detail === 'fleet_profile_required'
              ? c.invalidProfile
              : message(c, result.status),
        );
      await sync();
    });
  const copy = async (value) => {
    try {
      if ((await Clipboard.setStringAsync(value)) === false) throw Error('clipboard');
      setCopied(value);
    } catch {
      setError(c.exportFailed);
    }
  };
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background') {
        setCode('');
        setIssued(null);
        setCopied('');
      }
    });
    return () => sub.remove();
  }, []);
  return (
    <Page
      navigation={navigation}
      title={c.fleetTools}
      error={error}
      right={
        state?.failure == null &&
        !state?.pending && <Action compact icon="refresh-cw" label={c.retry} disabled={busy} onPress={refresh} />
      }
    >
      <View style={s.card}>
        <Text style={s.label}>{c.myId}</Text>
        <Text selectable style={s.text}>
          {id}
        </Text>
        <Action
          id="fleet-copy-id"
          icon="copy"
          label={copied === id ? c.copied : c.copy + ' ID'}
          onPress={() => copy(id)}
        />
        {fleet?.positions.map((m) => (
          <Text style={s.meta} key={m.id}>
            {m.label} · {names[m.position]}
          </Text>
        ))}
      </View>
      {fleet && role === 'client' && !fleet.owner && (
        <Action
          primary
          id="fleet-start"
          label={c.startFleet}
          disabled={busy}
          onPress={() => action(api.startFleet)}
        />
      )}
      {fleet?.owner && (
        <>
          <View style={s.card}>
            <Text style={s.label}>{c.invite}</Text>
            <Field
              testID="fleet-target"
              label={c.staffId}
              value={target}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={100}
              onChangeText={setTarget}
            />
            <View style={s.row}>
              {['driver', 'accountant', 'dispatcher', 'forwarder'].map((k) => (
                <Action
                  key={k}
                  id={'fleet-' + k}
                  label={names[k]}
                  selected={k === position}
                  onPress={() => setPosition(k)}
                />
              ))}
            </View>
            <Action
              id="fleet-invite"
              label={c.issue}
              disabled={busy || !target.trim() || target.trim() === id}
              onPress={() =>
                action(
                  () => api.invite(target.trim(), position),
                  (r) => {
                    setIssued({ ...r, target: target.trim(), position });
                    setTarget('');
                  },
                )
              }
            />
            {issued && fleet.staff.some((m) => m.pending && m.id === issued.target) && (
              <>
                <Text style={s.meta}>
                  {issued.target} · {names[issued.position]}
                </Text>
                <Text style={s.status}>{c.expiry}</Text>
                <Text selectable style={s.text}>
                  {issued.code}
                </Text>
                <Action
                  id="fleet-copy-code"
                  icon="copy"
                  label={copied === issued.code ? c.copied : c.copy + ' · ' + c.inviteCode}
                  onPress={() => copy(issued.code)}
                />
              </>
            )}
          </View>
          {fleet.staff.map((m) => (
            <View key={m.id} style={s.card}>
              <Text style={s.label}>
                {m.label} · {names[m.position]}
              </Text>
              <Text style={s.meta}>{m.pending ? c.pendingInvite : m.id}</Text>
              <Action id={'fleet-revoke-' + m.id} label={c.revoke} disabled={busy} onPress={() => setConfirm(m)} />
            </View>
          ))}
        </>
      )}
      <View style={s.card}>
        <Field
          testID="fleet-code"
          label={c.inviteCode}
          value={code}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={100}
          onChangeText={setCode}
        />
        <Action
          id="fleet-accept"
          label={c.acceptInvite}
          disabled={!state?.online || busy || !code.trim()}
          onPress={() =>
            action(
              () => api.accept(code.trim()),
              () => setCode(''),
            )
          }
        />
      </View>
      <AppConfirmModal
        visible={!!confirm}
        title={c.revoke}
        message={confirm?.label}
        cancelLabel={c.cancel}
        confirmLabel={c.revoke}
        destructive
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const member = confirm;
          setConfirm(null);
          setIssued(null);
          return action(() => api.revoke(member.id));
        }}
      />
    </Page>
  );
}

function CreateTripScreen({ navigation }) {
  const { c, s, api, run, busy, remember, state, sync, currency, alive } = useBook();
  const [f, set] = useState(() => ({
    title: '',
    vehicle_type: 'tractor',
    fleet_id: state?.fleet?.positions.find((m) => m.position === 'owner')?.id || null,
    currency: currency || 'KZT',
    trip_on: localExpenseDate(),
    client_id: newExpenseClientId(),
  }));
  const [error, setError] = useState('');
  const update = (k, v) => set((old) => ({ ...old, [k]: v }));
  const parks = (state?.fleet?.positions || []).filter((m) => m.drivers);
  const park = parks.find((m) => m.id === f.fleet_id);
  const field = (k, label, maxLength) => (
    <Field
      label={label}
      maxLength={maxLength}
      value={f[k] || ''}
      onChangeText={(v) => update(k, v)}
      autoFocus={k === 'title'}
    />
  );
  const save = () =>
    run(async () => {
      if (!f.title.trim()) {
        setError(c.invalid);
        return;
      }
      const r = await api.create(f);
      if (!alive.current || !navigation.isFocused()) return;
      if (!r.ok) {
        setError(message(c, r.status));
        return;
      }
      remember(f.currency);
      const result = await sync();
      if (!result?.trips.some((t) => t.id === r.id)) {
        setError(c.network);
        return;
      }
      if (alive.current && navigation.isFocused()) navigation.replace('TripLedger', { id: r.id });
    });
  return (
    <Page
      form
      navigation={navigation}
      close
      title={c.newTrip}
      error={error}
      footer={<Action id="book-create" primary disabled={busy} label={c.createTrip} onPress={save} />}
    >
      <Text style={s.label}>{c.vehicleName}</Text>
      {field('title', c.vehicleName, 80)}
      <Text style={s.label}>{c.type}</Text>
      <View style={s.row}>
        {types.map((k) => (
          <Action key={k} selected={k === f.vehicle_type} label={c[k]} onPress={() => update('vehicle_type', k)} />
        ))}
      </View>
      <View style={s.between}>
        <Text style={s.label}>{c.currency}</Text>
        <Currency value={f.currency} change={(v) => update('currency', v)} />
      </View>
      {parks.length > 0 && (
        <>
          <Text style={s.label}>{c.fleet}</Text>
          <View style={s.row}>
            {[{ id: null, label: c.personal }, ...parks].map((m) => (
              <Action
                key={m.id || 'personal'}
                label={m.label}
                selected={m.id === f.fleet_id}
                onPress={() => set((old) => ({ ...old, fleet_id: m.id, driver_id: null }))}
              />
            ))}
          </View>
        </>
      )}
      <Text style={s.label}>{c.modeDriver}</Text>
      <View style={s.row}>
        {[{ id: null, label: c.self }, ...(park?.drivers || [])].map((d) => (
          <Action
            label={d.label}
            key={d.id || 'self'}
            selected={(f.driver_id || null) === d.id}
            onPress={() => update('driver_id', d.id)}
          />
        ))}
      </View>
      <Text style={s.meta}>{c.optional}</Text>
      <View style={s.row}>
        <View style={s.grow}>{field('from_city', c.fromCity, 120)}</View>
        <View style={s.grow}>{field('to_city', c.toCity, 120)}</View>
      </View>
      {field('waybill', c.waybill, 80)}
    </Page>
  );
}

function AddExpenseScreen({ navigation, route }) {
  const { c, s, api, run, busy, remember, state, sync, currency, enqueue, hidden, alive } = useBook();
  const t = state?.trips.find((x) => x.id === route.params.id);
  const existing = t?.entries.find((e) => e.id === route.params.entry);
  const [f, set] = useState(() => ({
    vehicle_id: t?.vehicle_id,
    amount: existing ? decimalAmount(existing.amount_minor) : '',
    currency: existing?.currency || currency || t?.currency || 'KZT',
    category: existing?.category || 'fuel',
    description: existing?.description || '',
    spent_on: existing?.spent_on || localExpenseDate(),
    version: existing?.version,
    client_id: newExpenseClientId(),
    has_receipt: existing?.has_receipt,
  }));
  const [confirm, setConfirm] = useState(false),
    [error, setError] = useState(''),
    [picking, setPicking] = useState(false);
  const update = (patch) => set((old) => ({ ...old, ...patch }));
  const pick = async (camera) => {
    setPicking(true);
    setError('');
    try {
      const access = camera
        ? await Picker.requestCameraPermissionsAsync()
        : await Picker.requestMediaLibraryPermissionsAsync();
      if (!access.granted) {
        setError(c.denied);
        return;
      }
      const options = { mediaTypes: ['images'], quality: 0.85 };
      const result = await (camera ? Picker.launchCameraAsync(options) : Picker.launchImageLibraryAsync(options));
      if (result.canceled) return;
      const asset = result.assets[0],
        size = Math.max(asset.width, asset.height);
      const resize = asset.width > asset.height ? { width: 1280 } : { height: 1280 };
      const image = await Manipulator.manipulateAsync(asset.uri, size > 1280 ? [{ resize }] : [], {
        compress: 0.72,
        format: Manipulator.SaveFormat.JPEG,
        base64: true,
      });
      if (!image.base64 || image.base64.length > 1600000) {
        setError(c.photoError);
        return;
      }
      update({ receipt: { data: image.base64, mime: 'image/jpeg' }, remove_receipt: false, has_receipt: true });
    } catch {
      setError(c.photoError);
    } finally {
      setPicking(false);
    }
  };
  const save = () =>
    run(async () => {
      setConfirm(false);
      const amount = parseExpenseAmount(f.amount);
      if (!amount) {
        setError(c.invalid);
        return;
      }
      const body = {
        client_id: f.client_id,
        vehicle_id: f.vehicle_id,
        amount_minor: Number(amount.replace('.', '')),
        description: f.description.trim(),
        category: f.category,
        currency: f.currency,
        spent_on: f.spent_on,
        receipt: f.receipt,
        remove_receipt: f.remove_receipt,
        version: f.version,
      };
      if (existing) {
        const r = await api.save(t.id, body, existing.id);
        if (!r.ok) {
          setError(message(c, r.status));
          await sync();
          return;
        }
      } else {
        try {
          await enqueue(t.id, body);
        } catch {
          setError(c.disk);
          return;
        }
      }
      if (!alive.current) return;
      remember(f.currency);
      if (navigation.isFocused()) navigation.goBack();
      await sync();
    });
  if (
    !t ||
    t.archived ||
    t.unplaced ||
    t.vehicle_id !== f.vehicle_id ||
    (route.params.entry && !existing?.editable)
  )
    return <Page navigation={navigation} title={c.unavailable} />;
  if (existing && hidden) return <Page navigation={navigation} title={c.edit} right={<Privacy />} />;
  return (
    <Page
      form
      navigation={navigation}
      compact
      close
      title={existing ? c.edit : c.expenseTitle}
      subtitle={bookTitle(t, c)}
      error={error}
      footer={
        <Action
          primary
          id="book-save"
          disabled={busy || picking}
          label={existing ? c.save : c.saveExpense}
          onPress={existing ? () => setConfirm(true) : save}
        />
      }
    >
      <View style={s.between}>
        <View style={s.grow}>
          <Field
            label={c.amount}
            testID="book-amount"
            style={[s.input, s.number]}
            autoFocus
            keyboardType="decimal-pad"
            maxLength={12}
            value={f.amount}
            onChangeText={(amount) => update({ amount })}
          />
        </View>
        <Currency value={f.currency} change={(v) => update({ currency: v })} />
      </View>
      <View style={s.row}>
        {categories.map((k) => (
          <View key={k} style={s.third}>
            <Action
              id={'book-' + k}
              label={cat(c, k)}
              icon={icons[k]}
              selected={f.category === k}
              onPress={() => update({ category: k })}
            />
          </View>
        ))}
      </View>
      <View style={s.row}>
        <Text style={s.meta}>{c.receipt} · {c.optional}</Text>
        {f.receipt ? (
          <Image style={s.preview} source={{ uri: dataUri(f.receipt) }} />
        ) : f.has_receipt ? (
          <Text style={s.meta}>{c.receipt}</Text>
        ) : null}
        <Action
          label={c.camera}
          icon="camera"
          compact={!!f.has_receipt}
          disabled={picking || busy}
          onPress={() => pick(true)}
        />
        <Action
          label={c.gallery}
          icon="image"
          compact={!!f.has_receipt}
          disabled={picking || busy}
          onPress={() => pick(false)}
        />
        {!!f.has_receipt && (
          <Action
            compact
            label={c.removePhoto}
            icon="x"
            onPress={() => update({ has_receipt: false, receipt: undefined, remove_receipt: !!existing })}
          />
        )}
      </View>
      <Field
        label={c.comment + ' · ' + c.optional}
        maxLength={250}
        value={f.description}
        onChangeText={(description) => update({ description })}
      />
      <AppConfirmModal
        visible={confirm}
        title={c.confirmEdit}
        cancelLabel={c.cancel}
        confirmLabel={c.save}
        onCancel={() => setConfirm(false)}
        onConfirm={save}
      />
    </Page>
  );
}

function ExpenseReportScreen({ navigation, route }) {
  const { s, c, hidden, privateRef, alive, state, api, run, busy, sync } = useBook();
  const { toast } = useToast();
  const [copied, setCopied] = useState(false),
    [error, setError] = useState('');
  const { id, archive } = route.params;
  const trips = state?.trips.filter((t) => (id ? t.id === id : t.aggregate && !!t.archived === archive)) || [];
  const text = report(trips, c, hidden);
  useEffect(() => {
    setCopied(false);
  }, [text]);
  const send = (kind) =>
    run(async () => {
      setError('');
      if (hidden || !trips.length) return;
      try {
        const fresh = await sync();
        if (!alive.current || privateRef.current || !navigation.isFocused()) return;
        if (!fresh?.online) {
          setError(c.offline);
          return;
        }
        const allowed = fresh.trips.filter((t) => (id ? t.id === id : t.aggregate && !!t.archived === archive));
        if (!allowed.length || text !== report(allowed, c, false)) {
          setError(c.changed);
          return;
        }
        if (kind === 'copy') {
          if ((await Clipboard.setStringAsync(text)) === false) throw Error('clipboard');
          setCopied(true);
          toast(c.copied, 'success');
        } else if (kind === 'share') await shareText(text);
        else {
          const r = await api.report(id, kind, exportBody(allowed[0], c));
          if (!r.ok) {
            setError(r.status === 409 ? c.changed : c.exportFailed);
            return;
          }
          if (alive.current && !privateRef.current && navigation.isFocused()) await saveFile(r.data, kind);
        }
      } catch {
        setError(c.exportFailed);
      }
    });
  const locked =
    busy ||
    hidden ||
    !trips.length ||
    trips.some((t) => t.entries.some((e) => e.pending)) ||
    !trips.some((t) => t.entries.length);
  return (
    <Page navigation={navigation} title={c.reportTitle} subtitle={id && trips[0] ? bookTitle(trips[0], c) + ' · ' + routeLabel(trips[0], c) : undefined} right={<Privacy />} error={error}>
      <View style={s.hero}>
        <Text style={s.caption}>{c.totalExpenses} · {trips.reduce((n, t) => n + t.entries.length, 0)}</Text>
        <Text style={s.big}>{hidden ? '••••' : displayMoney(total(trips.flatMap((t) => t.entries), trips[0]?.currency))}</Text>
      </View>
      <View style={s.card}>
        <Text selectable={!hidden} style={s.report}>
          {trips.length ? text : c.unavailable}
        </Text>
      </View>
      <Action
        id="book-share"
        label={c.share + ' · WhatsApp / Telegram'}
        primary
        icon="share-2"
        disabled={locked}
        onPress={() => send('share')}
      />
      <Action
        id="book-copy"
        label={copied ? c.copied : c.copy}
        icon="copy"
        disabled={locked}
        onPress={() => send('copy')}
      />
      {!!id && (
        <View style={s.row}>
          {['pdf', 'xlsx'].map((k) => (
            <View key={k} style={s.grow}>
              <Action
                label={k === 'pdf' ? 'PDF' : 'Excel'}
                icon="download"
                disabled={locked}
                onPress={() => send(k)}
              />
            </View>
          ))}
        </View>
      )}
    </Page>
  );
}

function styles(colors) {
  const dark = colors.bg.toUpperCase() === '#0F1512';
  const ink = dark ? colors.text : '#183C3D',
    muted = dark ? colors.textMuted : '#526762',
    paper = colors.surface,
    edge = colors.border;
  const green = dark ? colors.driver : '#106B4A';
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: '#F4F0E8' },
    grow: { flex: 1, minWidth: 0 },
    header: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 8 },
    title: { color: ink, fontSize: 19, lineHeight: 24, fontWeight: '800', flexShrink: 1 },
    smallTitle: { fontSize: 16, lineHeight: 20 },
    cardTitle: { color: ink, fontSize: 17, lineHeight: 22, fontWeight: '800' },
    meta: { color: muted, fontSize: 13, lineHeight: 18, flexShrink: 1 },
    text: { color: ink, fontSize: 15, lineHeight: 21 },
    label: { color: ink, fontWeight: '700', fontSize: 15 },
    amount: { color: ink, fontWeight: '800', fontSize: 17, flexShrink: 1, fontVariant: ['tabular-nums'] },
    status: { color: dark ? colors.warning : '#904927', fontSize: 13, fontWeight: '700', flexShrink: 1 },
    notice: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 },
    alert: { color: dark ? colors.warning : '#983B28', fontSize: 14, paddingHorizontal: 16, paddingVertical: 6 },
    empty: { paddingVertical: 56, gap: 20 },
    body: { padding: 16, paddingTop: 6, gap: 12 },
    form: { flexShrink: 0, paddingHorizontal: 14, paddingVertical: 5, gap: 9 },
    between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
    third: { width: '32%', flexGrow: 1 },
    links: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    link: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    shade: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(10,30,30,0.48)' },
    currencySheet: {
      width: '78%',
      maxWidth: 310,
      padding: 12,
      gap: 10,
      borderRadius: 20,
      backgroundColor: dark ? colors.bg : '#F4F0E8',
    },
    currencyOptions: { maxHeight: 350 },
    currencyOption: {
      minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
      paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: edge,
    },
    action: {
      minHeight: 44,
      flexDirection: 'row',
      gap: 5,
      paddingHorizontal: 9,
      paddingVertical: 7,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 14,
      backgroundColor: paper,
      borderWidth: 1,
      borderColor: edge,
    },
    compact: { width: 44, paddingHorizontal: 0 },
    headerAction: { minHeight: 38, paddingHorizontal: 8, borderRadius: 10, flexShrink: 1 },
    headerText: { fontSize: 12, lineHeight: 16 },
    primary: { backgroundColor: '#106B4A', borderColor: '#106B4A', minHeight: 50 },
    selected: { backgroundColor: '#183C3D', borderColor: '#183C3D' },
    actionText: {
      color: green,
      fontSize: 14,
      lineHeight: 18,
      fontWeight: '700',
      textAlign: 'center',
      flexShrink: 1,
    },
    white: { color: 'white' },
    dim: { opacity: 0.5 },
    footer: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderTopColor: edge,
      borderTopWidth: StyleSheet.hairlineWidth,
    },
    card: {
      backgroundColor: paper,
      padding: 15,
      borderRadius: 18,
      gap: 6,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: edge,
    },
    featureCard: { borderLeftWidth: 3, borderLeftColor: '#168759' },
    badge: { alignSelf: 'flex-start', backgroundColor: '#E8F6EF', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3 },
    badgeText: { color: '#106B4A', fontSize: 12, fontWeight: '700' },
    entry: { paddingVertical: 9, borderBottomColor: edge, borderBottomWidth: StyleSheet.hairlineWidth, gap: 8 },
    entryMain: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
    categoryIcon: { width: 36, height: 36, borderRadius: 10, backgroundColor: '#E8F6EF', alignItems: 'center', justifyContent: 'center' },
    rule: { height: StyleSheet.hairlineWidth, backgroundColor: edge, marginVertical: 4 },
    hero: { paddingHorizontal: 18, paddingVertical: 14, borderRadius: 18, backgroundColor: paper, gap: 6 },
    caption: { color: muted, fontSize: 16, fontWeight: '600' },
    big: { color: ink, fontSize: 29, fontWeight: '800', fontVariant: ['tabular-nums'] },
    input: {
      borderRadius: 13,
      minHeight: 46,
      fontSize: 16,
      color: ink,
      backgroundColor: paper,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderWidth: 1,
      borderColor: edge,
    },
    number: { fontSize: 25, fontWeight: '700', minHeight: 52 },
    preview: { width: 46, height: 46, borderRadius: 10 },
    photo: { width: '100%', height: 300 },
    report: { color: ink, fontSize: 14, lineHeight: 21, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  });
}
