import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import Feather from '@expo/vector-icons/Feather';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { useAuth } from '../utils/AuthContext';
import { useI18n } from '../utils/useI18n';
import { useV1Colors } from '../theme/designV1';
import { workspaceAPI } from '../utils/expenseWorkspaceAPI';
import { getWorkspaceCopy } from '../utils/expenseWorkspaceCopy';
import { storage } from '../utils/storage';
import { EXPENSE_CURRENCIES, localExpenseDate, newExpenseClientId, parseExpenseAmount, validExpenseDate } from '../utils/expenseModel';
import AppConfirmModal from '../components/ui/AppConfirmModal';
import ExpenseDateField from '../components/ExpenseDateField';

const driverCategories = ['fuel', 'border', 'parking', 'lodging', 'food', 'repair', 'wash', 'daily', 'other', 'warehouse'];
const clientCategories = ['freight', 'customs', 'warehouse', 'handling', 'insurance', 'documents', 'other', 'fuel', 'border', 'repair', 'parking'];
const forwarderCategories = ['commission', 'freight', 'customs', 'warehouse', 'handling', 'insurance', 'documents', 'communication', 'other', 'fuel', 'border', 'repair', 'parking'];
const categoryIcons = { fuel: 'droplet', border: 'flag', parking: 'map-pin', lodging: 'home', food: 'coffee',
  repair: 'tool', wash: 'wind', daily: 'calendar', other: 'more-horizontal', freight: 'truck', customs: 'file-text',
  warehouse: 'archive', handling: 'package', insurance: 'shield', documents: 'file' };
const categoryKey = key => 'cat' + key.charAt(0).toUpperCase() + key.slice(1);
const contextKey = ctx => ctx.kind + ':' + (ctx.id || '');
const general = { kind: 'general', id: null, label: '', vehicles: [] };
const unassigned = { kind: 'unassigned', id: null, label: '', vehicles: [] };
const localeMap = { RU: 'ru-RU', KK: 'kk-KZ', EN: 'en-US', ZH: 'zh-CN', TR: 'tr-TR', UZ: 'uz-UZ', KY: 'ky-KG', TG: 'tg-TJ', BE: 'be-BY' };
const icons = { trip: 'truck', cargo: 'package', deal: 'file-text', general: 'layers', unassigned: 'link-2' };
const incomeCategories = ['settlement', 'advance', 'partial', 'additional', 'other'];

export default function ExpenseWorkspaceScreen({ navigation, route }) {
  const isFocused = useIsFocused();
  const { session } = useAuth();
  const { lang } = useI18n();
  const c = getWorkspaceCopy(lang);
  const themeColors = useV1Colors();
  const colors = String(themeColors.bg || '').toUpperCase() === '#0F1512' ? themeColors : {
    ...themeColors, bg: '#F4F0E8', surface: '#FFFFFF', text: '#183C3D', textMuted: '#617067',
    border: '#DCE4DE', driver: '#13845D', driverSoft: '#E3F1E9', error: '#AD4C36',
  };
  const insets = useSafeAreaInsets();
  const role = session?.user?.role;
  const owner = JSON.stringify([session?.user?.id || '', role || '']);
  const allowed = !!session?.user?.id && ['driver', 'client'].includes(role);
  const driver = role === 'driver';
  const fixedDeal = route?.params?.dealId || null;
  const [data, setData] = useState(null);
  const [filterState, setFilter] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sheet, setSheet] = useState(null);
  const [sheetOwner, setSheetOwner] = useState(null);
  const [purpose, setPurpose] = useState('filter');
  const [choices, setChoices] = useState({ items: [], q: '', next: null });
  const [choiceLoading, setChoiceLoading] = useState(false);
  const [form, setForm] = useState(null);
  const [detail, setDetail] = useState(null);
  const [photo, setPhoto] = useState(null);
  const [sheetError, setSheetError] = useState('');
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState({});
  const [pages, setPages] = useState({});
  const [confirm, setConfirm] = useState(false);
  const [visibleGroups, setVisibleGroups] = useState(20);
  const [tab, setTab] = useState('diary');
  // Из книжки открываем день и режим исходной записи, не меняя сохранённый выбор.
  const source = useRef(route?.name === 'AdvancedFinance' && ['driver', 'client', 'forwarder'].includes(route.params?.expenseMode)
    ? { owner, value: route.params.expenseMode, spentOn: route.params.spentOn } : null).current;
  const [savedMode, setSavedMode] = useState(source || { owner: null, value: null });
  const mode = savedMode.owner === owner ? savedMode.value : (role || 'driver');
  const [period, setPeriod] = useState(source?.spentOn ? 'custom' : 'month');
  const [currencyFilter, setCurrencyFilter] = useState('');
  const [movements, setMovements] = useState({ owner: null, items: [], next: null });
  const [journal, setJournal] = useState({ owner: null, items: [], next: null });
  const [periodFrom, setPeriodFrom] = useState(source?.spentOn || '');
  const [periodTo, setPeriodTo] = useState(source?.spentOn || '');
  const [financeVehicles, setFinanceVehicles] = useState([]);
  const [vehicleDraft, setVehicleDraft] = useState({ country:'', license_plate:'', make:'' });
  const scope = useRef(0);
  const choicesScope = useRef(0);
  const busyRef = useRef(false);
  const activeOwner = useRef(owner);
  const lastOwner = useRef(owner);
  const loadRef = useRef(null);
  activeOwner.current = owner;
  useEffect(() => {
    let active = true;
    const key = `ur_finance_mode_${session?.user?.id || ''}_${role || ''}`;
    if (source?.owner === owner && lastOwner.current === owner) return;
    storage.get(key).then(value => {
      if (!active) return;
      const selected = ['driver', 'client', 'forwarder'].includes(value) ? value : (role || 'driver');
      setSavedMode({ owner, value: selected });
    });
    return () => { active = false; };
  }, [owner, role, session?.user?.id, source]);
  const selectMode = value => {
    setSavedMode({ owner, value });
    storage.set(`ur_finance_mode_${session?.user?.id || ''}_${role || ''}`, value);
  };
  const current = data?.owner === owner ? data : null;
  const filter = current ? filterState : null;
  const activeForm = form?.owner === owner ? form : null;
  const activeDetail = detail?.owner === owner ? detail.item : null;
  const money = item => {
    try { return new Intl.NumberFormat(localeMap[lang] || 'en-US', { maximumFractionDigits: 2 }).format(Number(item.amount)) + ' ' + item.currency; }
    catch { return item.amount + ' ' + item.currency; }
  };
  const label = ctx => !ctx ? (driver ? c.allDriver : c.allClient)
    : ctx.kind === 'general' ? c.general : ctx.kind === 'unassigned' ? c.unassigned : ctx.label || ctx.id;
  const failure = result => result?.detail === 'expense_obligation_required' ? c.chooseObligation
    : result?.status === 409 ? c.changed : result?.status === 422 ? c.paymentInvalid : c.network;
  const obligationsFor = (ctx, direction, curr) => (current?.obligations || []).filter(o =>
    ctx && contextKey(o.context) === contextKey(ctx) && o.direction === direction && (!curr || o.currency === curr));
  const alive = (epoch, who) => scope.current === epoch && activeOwner.current === who;
  const bounds = () => {
    const today = localExpenseDate();
    if (period === 'today') return [today, today];
    if (period === 'week') {
      const d = new Date(today + 'T12:00:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      const start = localExpenseDate(d); const end = new Date(d); end.setDate(end.getDate() + 6);
      return [start, localExpenseDate(end)];
    }
    if (period === 'month') return [today.slice(0, 8) + '01', today];
    return [periodFrom, periodTo];
  };
  const load = useCallback(async () => {
    if (!allowed) return;
    const epoch = ++scope.current;
    choicesScope.current += 1;
    setLoading(true); setError('');
    const [from_date, to_date] = bounds();
    const movementFilters = { ...(from_date ? { from_date } : {}), ...(to_date ? { to_date } : {}),
      ...(currencyFilter ? { currency: currencyFilter } : {}),
      mode,
      ...(filterState ? { kind: filterState.kind, ...(filterState.id ? { context_id: filterState.id } : {}) } : {}) };
    const [summary, resolved, movementPage, journalPage] = await Promise.all([
      workspaceAPI.summary(movementFilters), fixedDeal ? workspaceAPI.resolveDeal(fixedDeal) : Promise.resolve(null),
      workspaceAPI.movements(0, 50, movementFilters),
      workspaceAPI.journal(0, 50, movementFilters),
    ]);
    if (!alive(epoch, owner)) return;
    setLoading(false);
    if (!summary.ok || (fixedDeal && !resolved?.ok) || !movementPage.ok || !journalPage.ok) {
      setError(failure(!summary.ok ? summary : !movementPage.ok ? movementPage : !journalPage.ok ? journalPage : resolved)); return;
    }
    setData({ ...summary, owner });
    setMovements({ owner, items: movementPage.movements || [], next: movementPage.next_offset });
    setJournal({ owner, items: journalPage.journal || [], next: journalPage.next_offset });
    if (fixedDeal) setFilter(resolved.context);
    setExpanded({}); setPages({});
  }, [allowed, owner, fixedDeal, lang, currencyFilter, period, periodFrom, periodTo, filterState, mode]);
  loadRef.current = load;
  useFocusEffect(useCallback(() => {
    setSheet(null); setForm(null); setDetail(null); setPhoto(null); setConfirm(false);
    setData(null); setExpanded({}); setPages({}); setVisibleGroups(20);
    return () => { scope.current += 1; choicesScope.current += 1; };
  }, [owner, fixedDeal]));
  useEffect(() => {
    if (lastOwner.current !== owner) {
      lastOwner.current = owner;
      if (source) { setPeriod('month'); setPeriodFrom(''); setPeriodTo(''); }
      setFilter(null); setData(null); setMovements({ owner: null, items: [], next: null });
      setJournal({ owner: null, items: [], next: null }); setExpanded({}); setPages({});
    }
    if (isFocused) loadRef.current?.();
  }, [load, isFocused]);

  const openSheet = type => { setSheetOwner(owner); setSheetError(''); setSheet(type); };
  const closeSheet = () => {
    if (busyRef.current) return;
    choicesScope.current += 1;
    if (confirm) { setConfirm(false); return; }
    if (sheet === 'vehicles' || (sheet === 'contexts' && purpose === 'form')) setSheet('form');
    else if (sheet === 'finance-vehicles' || sheet === 'vehicle-add') setSheet('private-trip');
    else if (sheet === 'photo') { setPhoto(null); setSheet('detail'); }
    else setSheet(null);
    setSheetError('');
  };
  const change = (key, value) => setForm(old => old && old.owner === owner ? { ...old, [key]: value } : old);
  const startForm = (item = null, ctx = null) => {
    if (busyRef.current) return;
    const selected = item ? item.context : ctx || filter;
    const vehicle = item?.vehicle_id || (selected?.vehicles?.length === 1 ? selected.vehicles[0].id : null);
    setForm({ owner, id: item?.id, version: item?.version, client_id: newExpenseClientId(),
      context: selected || null, vehicle_id: vehicle, amount: item?.amount || '', currency: item?.currency || 'KZT',
      finance_mode: mode, category: item?.category || (mode === 'driver' ? 'fuel' : mode === 'forwarder' ? 'commission' : 'freight'), spent_on: item?.spent_on || localExpenseDate(),
      description: item?.description || '', include_in_cost: item?.include_in_cost ?? true,
      recharge: item?.recharge ?? false, settles_obligation: item?.settles_obligation ?? false,
      obligation_id: item?.obligation_id || null,
      has_receipt: item?.has_receipt || false, receipt: null, remove_receipt: false });
    openSheet('form');
  };
  const startPrivateTrip = () => {
    setForm({ owner, client_id:newExpenseClientId(), from_city:'', to_city:'', trip_on:localExpenseDate(),
      vehicle_id:null, counterparty:'', mileage_km:'', amount:'', currency:'KZT', finance_mode:mode });
    openSheet('private-trip');
  };
  const loadFinanceVehicles = async () => {
    const epoch = scope.current;
    const result = await workspaceAPI.vehicles(mode);
    if (!alive(epoch, owner)) return;
    if (!result.ok) { setSheetError(failure(result)); return; }
    setFinanceVehicles(result.vehicles || []);
  };
  const saveFinanceVehicle = async () => {
    const country = vehicleDraft.country.trim().toUpperCase();
    const license_plate = vehicleDraft.license_plate.trim().toUpperCase();
    if (!/^[A-Z]{2,3}$/.test(country) || !license_plate) { setSheetError(c.invalid); return; }
    const epoch = scope.current; busyRef.current = true; setBusy(true); setSheetError('');
    try {
      const result = await workspaceAPI.saveVehicle({ ...vehicleDraft, country, license_plate, finance_mode:mode });
      if (!alive(epoch, owner)) return;
      if (!result.ok) { setSheetError(failure(result)); return; }
      const vehicle = result.vehicle;
      setFinanceVehicles(old => old.some(v => v.id === vehicle.id) ? old : [vehicle, ...old]);
      change('vehicle_id', vehicle.id); setVehicleDraft({ country:'', license_plate:'', make:'' }); setSheet('private-trip');
    } finally { busyRef.current = false; setBusy(false); }
  };
  const savePrivateTrip = async () => {
    if (!activeForm || busyRef.current) return;
    const f = activeForm;
    if (!f.from_city.trim() || !f.to_city.trim() || !validExpenseDate(f.trip_on)
        || (!!f.amount && !parseExpenseAmount(f.amount)) || (!!f.amount && !f.currency)) { setSheetError(c.invalid); return; }
    const epoch = scope.current; busyRef.current = true; setBusy(true); setSheetError('');
    try {
      const result = await workspaceAPI.privateTrip({ ...f, from_city:f.from_city.trim(), to_city:f.to_city.trim(),
        counterparty:f.counterparty.trim(), amount:f.amount ? parseExpenseAmount(f.amount) : null,
        mileage_km:f.mileage_km ? f.mileage_km.replace(',', '.') : null, finance_mode:mode });
      if (!alive(epoch, owner)) return;
      if (!result.ok) { setSheetError(failure(result)); return; }
      setSheet(null); setFilter(result.context); setTab('contexts'); await load();
    } finally { busyRef.current = false; setBusy(false); }
  };
  const loadChoices = async (q = '', offset = 0) => {
    const token = ++choicesScope.current;
    const epoch = scope.current;
    setChoiceLoading(true); setSheetError('');
    const result = await workspaceAPI.contexts(q, offset, mode);
    if (token !== choicesScope.current || !alive(epoch, owner)) return;
    setChoiceLoading(false);
    if (!result.ok) { setSheetError(failure(result)); return; }
    setChoices(old => ({ q, items: offset ? [...old.items, ...result.contexts.filter(x => !old.items.some(y => contextKey(y) === contextKey(x)))] : result.contexts,
      next: result.next_offset }));
  };
  const chooseContext = why => {
    setPurpose(why); setChoices({ items: [], q: '', next: null }); openSheet('contexts'); loadChoices();
  };
  const selectContext = ctx => {
    choicesScope.current += 1;
    if (purpose === 'filter') { setFilter(ctx); setExpanded({}); setPages({}); setVisibleGroups(20); setSheet(null); return; }
    if (purpose === 'revenue') { startRevenue(ctx); return; }
    if (purpose === 'obligation') { startRevenue(ctx); return; }
    if (purpose === 'income') { startIncome(ctx); return; }
    if (purpose === 'payment') { startPayment(ctx); return; }
    setForm(old => ({ ...old, context: ctx, vehicle_id: ctx?.vehicles?.length === 1 ? ctx.vehicles[0].id : null }));
    openSheet('form');
  };
  const loadGroup = async (ctx, append = false) => {
    const key = contextKey(ctx), epoch = scope.current;
    const offset = append ? pages[key]?.next : 0;
    if (append && offset == null) return;
    setPages(old => ({ ...old, [key]: { ...old[key], loading: true } }));
    const [from_date, to_date] = bounds();
    const result = await workspaceAPI.entries(ctx.kind, ctx.id, offset || 0,
      { ...(from_date ? { from_date } : {}), ...(to_date ? { to_date } : {}), ...(currencyFilter ? { currency: currencyFilter } : {}), mode });
    if (!alive(epoch, owner)) return;
    setPages(old => ({ ...old, [key]: result.ok
      ? { items: append ? [...(old[key]?.items || []), ...result.expenses] : result.expenses, next: result.next_offset, loading: false }
      : { ...old[key], loading: false, error: failure(result) } }));
  };
  const toggle = ctx => {
    const key = contextKey(ctx);
    if (!expanded[key] && !pages[key]) loadGroup(ctx);
    setExpanded(old => ({ ...old, [key]: !old[key] }));
  };
  const save = async () => {
    if (!activeForm || busyRef.current) return;
    const f = activeForm, ctx = f.context, amount = parseExpenseAmount(f.amount);
    if (!ctx || (!f.id && ctx.kind === 'unassigned') || !amount || !validExpenseDate(f.spent_on)
        || (ctx.vehicles?.length > 1 && !f.vehicle_id)) { setSheetError(c.invalid); return; }
    const body = { client_id: f.client_id, kind: ctx.kind, context_id: ctx.id || null, vehicle_id: f.vehicle_id || null,
      amount, currency: f.currency, category: f.category, spent_on: f.spent_on, description: f.description.trim(),
      finance_mode: mode, include_in_cost: driver ? true : f.include_in_cost, recharge: driver ? false : f.recharge,
      settles_obligation: !!f.settles_obligation,
      obligation_id: f.obligation_id || null,
      ...(f.version ? { version: f.version } : {}), ...(f.receipt ? { receipt: f.receipt } : {}),
      remove_receipt: !!f.remove_receipt };
    const epoch = scope.current; busyRef.current = true; setBusy(true); setSheetError('');
    try {
      const result = await workspaceAPI.save(body, f.id);
      if (!alive(epoch, owner)) return;
      if (!result.ok) { setSheetError(failure(result)); return; }
      setSheet(null); setForm(null); await load();
    } finally { busyRef.current = false; setBusy(false); }
  };
  const remove = async () => {
    if (!activeDetail || busyRef.current) return;
    const epoch = scope.current; busyRef.current = true; setBusy(true); setConfirm(false);
    try {
      const result = activeDetail.type === 'movement'
        ? await workspaceAPI.removeMovement(activeDetail.id, activeDetail.version, mode)
        : await workspaceAPI.remove(activeDetail.id, activeDetail.version);
      if (!alive(epoch, owner)) return;
      if (!result.ok) { setSheetError(failure(result)); return; }
      setSheet(null); setDetail(null); await load();
    } finally { busyRef.current = false; setBusy(false); }
  };
  const pickPhoto = async camera => {
    if (busyRef.current) return;
    const epoch = scope.current; busyRef.current = true; setBusy(true); setSheetError('');
    try {
      const permission = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) { setSheetError(c.photoError); return; }
      const options = { mediaTypes: ['images'], quality: 0.85 };
      const result = camera ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      const actions = asset.width > 1600 ? [{ resize: { width: 1600 } }] : [];
      const image = await ImageManipulator.manipulateAsync(asset.uri, actions, { compress: 0.75, format: ImageManipulator.SaveFormat.JPEG, base64: true });
      if (!alive(epoch, owner)) return;
      if (!image.base64 || image.base64.length > 6990508) { setSheetError(c.photoError); return; }
      setForm(old => ({ ...old, receipt: { mime: 'image/jpeg', data: image.base64 }, preview: image.uri, remove_receipt: false }));
    } catch { if (alive(epoch, owner)) setSheetError(c.photoError); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const viewPhoto = async item => {
    const epoch = scope.current;
    openSheet('photo'); setPhoto(null);
    const result = item.type === 'movement'
      ? await workspaceAPI.movementReceipt(item.id, mode) : await workspaceAPI.receipt(item.id);
    if (!alive(epoch, owner)) return;
    if (!result.ok) { setSheetError(failure(result)); return; }
    setPhoto('data:' + result.mime + ';base64,' + result.data);
  };
  const startRevenue = (ctx, rev = null) => {
    if (!ctx || ['general', 'unassigned'].includes(ctx.kind)) return;
    setForm({ owner, context: ctx, id: rev?.id, direction: rev?.direction || 'incoming', counterparty: rev?.counterparty || '', finance_mode: mode,
      amount: rev?.amount || '', currency: rev?.currency || 'KZT', version: rev?.version });
    openSheet('revenue');
  };
  const startIncome = ctx => {
    const selected = ctx || general;
    setForm({ owner, type: 'movement', context: selected, direction: 'incoming', category: 'additional', finance_mode: mode,
      amount: '', currency: 'KZT', movement_on: localExpenseDate(), client_id: newExpenseClientId(), comment: '' });
    openSheet('movement');
  };
  const startPayment = (ctx, item = null) => {
    if (!item && (!ctx || ['general', 'unassigned'].includes(ctx.kind))) return;
    const selected = item?.context || ctx;
    const direction = item?.direction || (driver ? 'incoming' : 'outgoing');
    const candidates = obligationsFor(selected, direction, item?.currency || 'KZT');
    setForm({ owner, type: 'movement', id: item?.id, version: item?.version, context: selected, finance_mode: mode,
      direction, obligation_id: item?.obligation_id || (candidates.length === 1 ? candidates[0].id : null), category: item?.category || 'settlement',
      amount: item?.amount || '', currency: item?.currency || 'KZT', movement_on: item?.movement_on || localExpenseDate(),
      client_id: newExpenseClientId(), comment: item?.comment || '', has_receipt: item?.has_receipt || false,
      receipt: null, remove_receipt: false });
    openSheet('movement');
  };
  const savePayment = async () => {
    if (!activeForm || busyRef.current) return;
    const f = activeForm, amount = parseExpenseAmount(f.amount);
    if (!f.context || (f.context.kind !== 'general' && !f.context.id) || !amount || !validExpenseDate(f.movement_on)) { setSheetError(c.invalid); return; }
    const epoch = scope.current; busyRef.current = true; setBusy(true); setSheetError('');
    try {
      const result = await workspaceAPI.saveMovement({ client_id: f.client_id, kind: f.context.kind,
        context_id: f.context.id || null, direction: f.direction, amount, currency: f.currency,
        movement_on: f.movement_on, comment: f.comment.trim(), category: f.category || 'settlement',
        obligation_id: f.obligation_id || null,
        ...(f.version ? { version: f.version } : {}), ...(f.receipt ? { receipt: f.receipt } : {}),
        remove_receipt: !!f.remove_receipt, finance_mode: mode }, f.id);
      if (!alive(epoch, owner)) return;
      if (!result.ok) { setSheetError(failure(result)); return; }
      setSheet(null); setForm(null); await load();
    } finally { busyRef.current = false; setBusy(false); }
  };
  const saveRevenue = async () => {
    if (!activeForm || busyRef.current) return;
    const amount = parseExpenseAmount(activeForm.amount);
    if (!amount) { setSheetError(c.invalid); return; }
    const epoch = scope.current; busyRef.current = true; setBusy(true);
    try {
      const result = await workspaceAPI.obligation({ kind: activeForm.context.kind, context_id: activeForm.context.id,
        direction: activeForm.direction || 'incoming', amount, currency: activeForm.currency,
        counterparty: (activeForm.counterparty || '').trim(), ...(activeForm.id ? { id:activeForm.id } : {}),
        finance_mode: mode,
        ...(activeForm.version ? { version: activeForm.version } : {}) });
      if (!alive(epoch, owner)) return;
      if (!result.ok) { setSheetError(failure(result)); return; }
      setSheet(null); setForm(null); await load();
    } finally { busyRef.current = false; setBusy(false); }
  };
  const loadMoreMovements = async () => {
    if (loading || movements.next == null || movements.owner !== owner) return;
    const epoch = scope.current, [from_date, to_date] = bounds();
    const result = await workspaceAPI.movements(movements.next, 50, {
      ...(from_date ? { from_date } : {}), ...(to_date ? { to_date } : {}), ...(currencyFilter ? { currency: currencyFilter } : {}),
      mode,
      ...(filterState ? { kind: filterState.kind, ...(filterState.id ? { context_id: filterState.id } : {}) } : {}),
    });
    if (!alive(epoch, owner)) return;
    if (result.ok) setMovements(old => old.owner === owner
      ? { ...old, items: [...new Map([...old.items, ...result.movements].map(item => [item.id, item])).values()], next: result.next_offset } : old);
    else setError(failure(result));
  };
  const loadMoreJournal = async () => {
    if (loading || journal.next == null || journal.owner !== owner) return;
    const epoch = scope.current, [from_date, to_date] = bounds();
    const result = await workspaceAPI.journal(journal.next, 50, {
      ...(from_date ? { from_date } : {}), ...(to_date ? { to_date } : {}),
      ...(currencyFilter ? { currency: currencyFilter } : {}), mode,
      ...(filterState ? { kind: filterState.kind, ...(filterState.id ? { context_id: filterState.id } : {}) } : {}),
    });
    if (!alive(epoch, owner)) return;
    if (result.ok) setJournal(old => old.owner === owner
      ? { ...old, items: [...new Map([...old.items, ...result.journal].map(item => [item.type + ':' + item.id, item])).values()], next: result.next_offset } : old);
    else setError(failure(result));
  };
  const accent = colors.driver;
  const txt = (value, style) => <Text style={[styles.text, { color: colors.text }, style]}>{value}</Text>;
  const muted = value => <Text style={[styles.muted, { color: colors.textMuted }]}>{value}</Text>;
  const button = (title, icon, action, primary = false, testID) => (
    <Pressable key={testID} accessibilityRole="button" testID={testID} disabled={busy} onPress={action}
      style={[styles.button, { borderColor: primary === true ? accent : colors.border,
        backgroundColor: primary === true ? accent : primary === 'soft' ? colors.driverSoft : colors.surface },
        ['workspace-add','workspace-add-income'].includes(testID) && styles.actionButton]}>
      {icon && <Feather name={icon} size={18} color={primary === true ? '#fff' : accent} />}
      <Text style={[styles.buttonText, { color: primary === true ? '#fff' : colors.text }]}>{title}</Text>
    </Pressable>
  );
  const chip = (title, selected, action, icon, id) => (
    <Pressable key={id || title} testID={id} accessibilityRole="button" accessibilityState={{ selected }} onPress={action} disabled={busy}
      style={[styles.chip, { backgroundColor: selected ? colors.driverSoft : colors.surface,
        borderColor: selected ? accent : colors.border }]}>
      {icon && <Feather name={icon} size={15} color={selected ? accent : colors.textMuted} />}
      {txt(title, { color: selected ? colors.text : colors.textMuted, fontSize: 13, fontWeight: '600' })}
    </Pressable>
  );
  const input = (title, value, onChange, props = {}) => <View style={styles.field}>
    {txt(title, styles.label)}
    <TextInput value={value} onChangeText={onChange} placeholderTextColor={colors.textMuted}
      testID={"workspace-input-" + title} accessibilityLabel={title} editable={!busy} style={[styles.input, { color: colors.text, borderColor: colors.border,
        backgroundColor: colors.surface }, props.multiline && styles.multiline]} {...props} />
  </View>;
  const groupList = current?.groups || [];
  const groups = filter ? groupList.filter(g => contextKey(g.context) === contextKey(filter)) : groupList;
  if (filter && !groups.length) groups.push({ context: filter, count: 0, receipt_count: 0, totals: [], revenue: null, margin: null });
  const comparableCash = () => {
    const currentNet = new Map((current?.cash?.net || []).map(item => [item.currency, item]));
    const previousNet = new Map((current?.comparison?.cash?.net || []).map(item => [item.currency, item]));
    return [...currentNet.entries()].filter(([currency]) => previousNet.has(currency)).map(([currency, now]) =>
      ({ currency, now, before:previousNet.get(currency) }));
  };
  const showAdd = ctx => {
    if (ctx && ctx.kind !== 'unassigned') startForm(null, ctx);
    else if (filter && filter.kind !== 'unassigned') startForm(null, filter);
    else { startForm(); chooseContext('form'); }
  };
  const card = group => {
    const ctx = group.context, key = contextKey(ctx), page = pages[key], isOpen = expanded[key];
    return <View key={key} style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Pressable testID={"workspace-group-" + key} accessibilityRole="button" accessibilityState={{ expanded: !!isOpen }} onPress={() => toggle(ctx)} style={styles.groupHead}>
        <View style={[styles.iconWell, { backgroundColor: colors.driverSoft }]}><Feather name={icons[ctx.kind] || 'layers'} size={21} color={accent} /></View>
        <View style={styles.flex}>
          {txt(label(ctx), styles.groupTitle)}
          {muted([ctx.vehicles?.map(v => v.plate).filter(Boolean).join(', '), ctx.date?.slice(0, 10)].filter(Boolean).join(' · '))}
        </View>
        <Feather name={isOpen ? 'chevron-up' : 'chevron-down'} size={21} color={colors.textMuted} />
      </Pressable>
      <View style={styles.groupStats}>
        {group.totals.map(t => <Text key={t.currency} style={[styles.statMoney, { color: colors.text }]}>{money(t)}</Text>)}
        {muted(c.records + ' · ' + group.count + '    ' + c.receipts + ' · ' + group.receipt_count)}
      </View>
      {!driver && !['general', 'unassigned'].includes(ctx.kind) && <View style={styles.groupStats}>
        {group.revenue ? muted(c.revenue + ': ' + money(group.revenue)) : null}
        {group.margin ? muted(c.margin + ': ' + money(group.margin)) : group.revenue ? muted(c.needRate) : null}
      </View>}
      {!!group.cash && <View style={styles.groupStats}>
        {!!group.cash.received?.length && muted(c.received + ': ' + group.cash.received.map(money).join(' · '))}
        {!!group.cash.paid?.length && muted(c.paid + ': ' + group.cash.paid.map(money).join(' · '))}
      </View>}
      {isOpen && <View style={[styles.groupBody, { borderColor: colors.border }]}>
        {page?.loading && <ActivityIndicator color={accent} />}
        {page?.error && <View>{muted(page.error)}{button(c.retry, 'refresh-cw', () => loadGroup(ctx))}</View>}
        {page?.items?.map(item => <Pressable key={item.id} testID={"workspace-entry-" + item.id} accessibilityRole="button" onPress={() => {
          setDetail({ owner, item }); openSheet('detail');
        }} style={[styles.entry, { borderColor: colors.border }]}>
          <Feather name={categoryIcons[item.category] || 'file'} size={18} color={accent} />
          <View style={styles.flex}>{txt(c[categoryKey(item.category)] || item.category, styles.label)}
            {muted(item.spent_on + (item.has_receipt ? ' · ' + c.receipt : ''))}</View>
          {txt(money(item), styles.entryMoney)}<Feather name="more-horizontal" size={17} color={colors.textMuted} />
        </Pressable>)}
        {page && !page.loading && !page.error && !page.items?.length && muted(c.noRecords)}
        {page?.next != null && button(c.more, 'chevron-down', () => loadGroup(ctx, true))}
        {ctx.kind !== 'unassigned' && button(c.add, 'plus', () => startForm(null, ctx))}
        {!driver && !['general', 'unassigned'].includes(ctx.kind) && button(c.setRevenue, 'edit-2', () => startRevenue(ctx, group.revenue), false, 'workspace-set-group-revenue')}
      </View>}
    </View>;
  };
  const sheetTitle = sheet === 'form' ? (activeForm?.id ? c.edit : c.add) : sheet === 'contexts' ? c.choose
    : sheet === 'detail' ? c.records : sheet === 'photo' ? c.receipt : sheet === 'vehicles' ? c.vehicle
      : sheet === 'movement' ? c.addPayment : sheet === 'private-trip' ? c.privateTrip
        : sheet === 'finance-vehicles' ? c.selectVehicle : sheet === 'vehicle-add' ? c.addVehicle : c.setRevenue;
  return <SafeAreaView style={[styles.safe, { backgroundColor: colors.bg }]}>
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel={c.back} onPress={() => navigation.goBack()} style={styles.back}>
        <Feather name="arrow-left" size={25} color={colors.text} />
      </Pressable>
      <View style={styles.flex}>{txt(c.title, styles.title)}</View>
    </View>
    {!allowed ? muted(c.privateDriver) : <ScrollView contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading && !!current} onRefresh={load} tintColor={accent} />}>
      <View style={styles.chips}>{[['driver',c.modeDriver],['client',c.modeClient],['forwarder',c.modeForwarder]].map(([value,title]) =>
        chip(title, mode === value, () => selectMode(value), null, 'workspace-mode-' + value))}</View>
      <View style={styles.chips}>{[['today',c.today],['week',c.week],['month',c.month],['custom',c.period]].map(([value,title]) =>
        chip(title, period === value, () => setPeriod(value), null, 'workspace-period-' + value))}</View>
      {muted(c.timeZone + ': ' + (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'))}
      {period === 'custom' && <View style={styles.field}>
        <ExpenseDateField value={periodFrom || localExpenseDate()} onChange={setPeriodFrom} label={c.startDate} locale={localeMap[lang]} colors={colors} />
        <ExpenseDateField value={periodTo || localExpenseDate()} onChange={setPeriodTo} label={c.endDate} locale={localeMap[lang]} colors={colors} />
        {button(c.retry, 'refresh-cw', load)}</View>}
      <View style={styles.chips}>{['',...EXPENSE_CURRENCIES].map(v => chip(v || c.currencyAll, currencyFilter === v,
        () => setCurrencyFilter(v), null, 'workspace-currency-' + (v || 'all')))}</View>
      <View style={styles.tabs}>{[['diary',c.diary],['contexts',c.tripsCargo],['payments',c.payments],['reports',c.reports]].map(([value,title]) =>
        <Pressable key={value} testID={'workspace-tab-' + value} accessibilityRole="button" accessibilityState={{ selected: tab === value }}
          onPress={() => setTab(value)} style={[styles.tab,{borderBottomColor:tab===value?accent:'transparent'}]}>
          <Text style={{color:tab===value?accent:colors.textMuted,fontSize:12,lineHeight:16,fontWeight:'700',textAlign:'center'}}>{title}</Text>
        </Pressable>)}</View>
      <View style={[styles.hero, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <View style={styles.heroTop}><View style={[styles.iconWell, { backgroundColor: colors.driverSoft }]}>
          <Feather name="pie-chart" size={22} color={accent} /></View><View style={styles.flex}>
          {muted(c.cashResult)}{txt(label(filter), styles.heroLabel)}</View></View>
        {loading && !current ? <ActivityIndicator color={accent} /> : (current?.cash?.net || []).map(t => <Text key={t.currency} style={[styles.heroMoney, { color: colors.text }]}>{money(t)}</Text>)}
        {muted(c.received + ': ' + ((current?.cash?.received || []).map(money).join(' · ') || '—'))}
        {muted(c.paid + ': ' + ((current?.cash?.paid || []).map(money).join(' · ') || '—'))}
        {muted(c.total + ': ' + ((filter
          ? groupList.find(g => contextKey(g.context) === contextKey(filter))?.totals || []
          : current?.totals || []).map(money).join(' · ') || '—'))}
        {!!current?.obligations?.length && current.obligations.map(o => <View key={o.id || contextKey(o.context) + o.direction + o.currency}>
          {!!o.counterparty && muted(c.counterparty + ': ' + o.counterparty)}
          {muted(c.agreed + ': ' + o.agreed + ' ' + o.currency)}
          {muted((o.direction === 'incoming' ? c.received : c.paid) + ': ' + o.received_or_paid + ' ' + o.currency)}
          {muted((o.direction === 'incoming' ? c.toReceive : c.toPay) + ': ' + o.remaining + ' ' + o.currency)}
          {Number(o.overpaid) > 0 && muted(c.overpaid + ': ' + o.overpaid + ' ' + o.currency)}
          {o.id && o.context?.kind !== 'general' && button(c.edit, 'edit-2', () => startRevenue(o.context, o), false, 'workspace-obligation-edit-' + o.id)}
        </View>)}
      </View>
      {muted(driver ? c.privateDriver : c.privateClient)}
      {!fixedDeal && button(label(filter), 'sliders', () => chooseContext('filter'), false, 'workspace-filter')}
      {tab === 'diary' && <View style={styles.row}>{button(c.addExpense, 'minus-circle', () => showAdd(null), 'soft', 'workspace-add')}
        {button(c.addIncome, 'plus-circle', () => chooseContext('income'), true, 'workspace-add-income')}</View>}
      {tab === 'payments' && <View style={styles.row}>{button(c.addPayment, 'plus', () => chooseContext('payment'), true, 'workspace-add-payment')}
        {button(c.addObligation, 'file-plus', () => chooseContext('obligation'), 'soft', 'workspace-add-obligation')}</View>}
      {!!error && <View>{muted(error)}{button(c.retry, 'refresh-cw', load)}</View>}
      {tab === 'payments' && <>
        {!movements.items.length && !loading && muted(c.noPayments)}
        {movements.items.map(m => <View key={m.id} style={[styles.card,{backgroundColor:colors.surface,borderColor:colors.border}]}>
          <Pressable accessibilityRole="button" onPress={() => { setDetail({owner,item:{...m,type:'movement'}}); openSheet('detail'); }}>
            {txt((m.direction === 'incoming' ? '+' : '−') + money(m), styles.statMoney)}
            {muted(label(m.context) + ' · ' + m.movement_on + (m.has_receipt ? ' · ' + c.receipt : ''))}{!!m.comment && muted(m.comment)}</Pressable>
          <View style={styles.row}>{button(c.edit,'edit-2',() => startPayment(m.context,m))}
            {button(c.remove,'trash-2',() => { setDetail({owner,item:{...m,type:'movement'}}); openSheet('detail'); setConfirm(true); })}</View></View>)}
        {movements.next != null && button(c.more,'chevron-down',loadMoreMovements)}
      </>}
      {tab === 'diary' && <>
        {journal.items.map(m => <Pressable key={'journal-'+m.type+'-'+m.id} testID={'workspace-journal-'+m.type+'-'+m.id} accessibilityRole="button"
          onPress={() => m.type === 'movement' ? (setDetail({owner,item:m}), openSheet('detail')) : startForm(m)}
          style={[styles.card,{backgroundColor:colors.surface,borderColor:colors.border}]}>
          {txt((m.direction === 'incoming' ? '+' : '−') + money(m),styles.statMoney)}
          {muted((m.type === 'expense' ? (c[categoryKey(m.category)] || m.category || c.expense) :
            (c['income'+String(m.category||'').charAt(0).toUpperCase()+String(m.category||'').slice(1)] || m.category || c.payments))
            + ' · ' + label(m.context) + ' · ' + m.date + (m.has_receipt ? ' · ' + c.receipt : ''))}
          {!!(m.comment || m.description) && muted(m.comment || m.description)}</Pressable>)}
        {journal.next != null && button(c.more,'chevron-down',loadMoreJournal,'soft','workspace-journal-more')}
      </>}
      {tab === 'reports' && <View style={[styles.card,{backgroundColor:colors.surface,borderColor:colors.border}]}>
        {txt(c.reports,styles.groupTitle)}{muted(c.received + ': ' + ((current?.cash?.received || []).map(money).join(' · ') || '—'))}
        {muted(c.paid + ': ' + ((current?.cash?.paid || []).map(money).join(' · ') || '—'))}
        {muted(c.cashResult + ': ' + ((current?.cash?.net || []).map(money).join(' · ') || '—'))}
        {current?.comparison && <View>{muted(c.comparison + ' · ' + c.previousPeriod + ': ' + current.comparison.from_date + ' – ' + current.comparison.to_date)}
          {comparableCash().map(row => muted(row.currency + ' · ' + money(row.now) + ' / ' + money(row.before)))}</View>}
        {(current?.cost_behavior?.variable || []).map(item => muted(c.variableCost + ': ' + money(item)))}
        {(current?.cost_behavior?.fixed || []).map(item => muted(c.fixedCost + ': ' + money(item)))}
        {!current?.cost_behavior?.fixed?.length && muted(c.fixedCost + ': ' + c.noFixedCategories)}
        {(current?.cost_behavior?.unclassified || []).map(item => muted(c.unclassified + ': ' + money(item)))}
        {(current?.vehicles || []).map(vehicle => <View key={vehicle.vehicle_id + ':' + vehicle.currency} style={styles.rowBetween}>
          {muted(c.vehicle + (vehicle.plate ? ' · ' + vehicle.plate : ''))}{muted(money(vehicle))}</View>)}
        {(current?.categories || []).map(item => {
          const peers = current.categories.filter(x => x.currency === item.currency);
          const max = Math.max(...peers.map(x => Number(x.amount)), 1);
          return <View key={item.category + item.currency} style={styles.categoryReport}>
            <View style={styles.rowBetween}>{muted(c[categoryKey(item.category)] || item.category)}{muted(money(item))}</View>
            <View style={[styles.barTrack,{backgroundColor:colors.border}]}><View style={[styles.barFill,{backgroundColor:accent,width:(Number(item.amount)/max*100)+'%'}]} /></View>
          </View>;
        })}
        {!current?.count && !current?.movement_count && muted(c.noRecords)}
      </View>}
      {!driver && tab === 'diary' && <View>{button(c.setRevenue, 'edit-2', () => {
        if (filter && !['general', 'unassigned'].includes(filter.kind)) {
          const existing = groupList.find(g => contextKey(g.context) === contextKey(filter));
          startRevenue(filter, existing?.revenue);
        } else chooseContext('revenue');
      })}</View>}
      {['diary','contexts'].includes(tab) && <>
        <View style={styles.sectionTitle}>{txt(tab === 'diary' ? c.diary : c.tripsCargo, styles.groupTitle)}</View>
        {tab === 'contexts' && button(c.privateTrip, 'plus', startPrivateTrip, 'soft', 'workspace-add-private-trip')}
        {!loading && !error && !groups.length && muted(c.empty)}
        {groups.slice(0, visibleGroups).map(card)}
        {groups.length > visibleGroups && button(c.more, 'chevron-down', () => setVisibleGroups(n => n + 20))}
      </>}
    </ScrollView>}
    <Modal visible={!!sheet && sheetOwner === owner} transparent animationType="slide" onRequestClose={closeSheet}>
      <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.backdrop} onPress={closeSheet} accessibilityLabel={c.close} />
        <View style={[styles.sheet, { backgroundColor: colors.bg, borderColor: colors.border }]}>
          <View style={styles.sheetHead}>{txt(sheetTitle, styles.sheetTitle)}
            <Pressable testID="workspace-close" accessibilityRole="button" accessibilityLabel={c.close} onPress={closeSheet} style={styles.back}>
              <Feather name="x" size={23} color={colors.text} /></Pressable>
          </View>
          <ScrollView style={styles.sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetContent}>
            {sheet === 'contexts' && <>
              {input(c.search, choices.q, q => setChoices(old => ({ ...old, q })), { onSubmitEditing: () => loadChoices(choices.q), returnKeyType: 'search' })}
              {button(c.search, 'search', () => loadChoices(choices.q))}
              {purpose === 'filter' && button(driver ? c.allDriver : c.allClient, 'layers', () => selectContext(null), false, 'workspace-context-all')}
              {['form','income'].includes(purpose) && button(c.general, 'layers', () => selectContext(general))}
              {purpose === 'filter' && button(c.unassigned, 'link-2', () => selectContext(unassigned))}
              {choices.items.map(ctx => button(label(ctx) + (ctx.vehicles?.[0]?.plate ? ' · ' + ctx.vehicles[0].plate : ''), icons[ctx.kind], () => selectContext(ctx), false, contextKey(ctx)))}
              {choiceLoading && <ActivityIndicator color={accent} />}
              {!choiceLoading && !choices.items.length && muted(c.noRecords)}
              {choices.next != null && button(c.more, 'chevron-down', () => loadChoices(choices.q, choices.next))}
            </>}
            {sheet === 'private-trip' && activeForm && <>
              {input(c.fromCity, activeForm.from_city, v => change('from_city', v), { maxLength:120 })}
              {input(c.toCity, activeForm.to_city, v => change('to_city', v), { maxLength:120 })}
              <ExpenseDateField value={activeForm.trip_on} onChange={v => change('trip_on', v)} label={c.date} locale={localeMap[lang]} colors={colors} />
              {button(financeVehicles.find(v => v.id === activeForm.vehicle_id)?.plate || c.selectVehicle, 'truck', () => {
                setSheet('finance-vehicles'); loadFinanceVehicles();
              })}
              {input(c.counterparty, activeForm.counterparty, v => change('counterparty', v), { maxLength:120 })}
              {input(c.mileage, activeForm.mileage_km, v => change('mileage_km', v), { keyboardType:'decimal-pad', maxLength:12 })}
              {input(c.rate, activeForm.amount, v => change('amount', v), { keyboardType:'decimal-pad', maxLength:16 })}
              {!!activeForm.amount && <View style={styles.chips}>{EXPENSE_CURRENCIES.map(v => chip(v, activeForm.currency === v,
                () => change('currency', v), null, 'private-trip-currency-' + v))}</View>}
            </>}
            {sheet === 'finance-vehicles' && <>
              {financeVehicles.map(v => button([v.country, v.plate, v.make].filter(Boolean).join(' · '), 'truck', () => {
                change('vehicle_id', v.id); setSheet('private-trip');
              }, false, 'finance-vehicle-' + v.id))}
              {button(c.addVehicle, 'plus', () => { setVehicleDraft({ country:'', license_plate:'', make:'' }); setSheet('vehicle-add'); }, 'soft', 'workspace-new-finance-vehicle')}
              {!financeVehicles.length && muted(c.noVehicle)}
            </>}
            {sheet === 'vehicle-add' && <>
              {input(c.country, vehicleDraft.country, v => setVehicleDraft(old => ({ ...old, country:v })), { maxLength:3, autoCapitalize:'characters' })}
              {input(c.plate, vehicleDraft.license_plate, v => setVehicleDraft(old => ({ ...old, license_plate:v })), { maxLength:32, autoCapitalize:'characters' })}
              {input(c.make, vehicleDraft.make, v => setVehicleDraft(old => ({ ...old, make:v })), { maxLength:80 })}
            </>}
            {sheet === 'form' && activeForm && <>
              <View style={styles.field}>{txt(c.context, styles.label)}
                {button(activeForm.context ? label(activeForm.context) : c.chooseContext, 'layers', () => chooseContext('form'))}
              </View>
              {activeForm.context?.vehicles?.length > 0 && <View style={styles.field}>{txt(c.vehicle, styles.label)}
                {button(activeForm.context.vehicles.find(v => v.id === activeForm.vehicle_id)?.plate || c.chooseVehicle,
                  'truck', () => openSheet('vehicles'))}
              </View>}
              {input(c.amount, activeForm.amount, v => change('amount', v), { keyboardType: 'decimal-pad', maxLength: 16, placeholder: '0.00' })}
              {txt(c.currency, styles.label)}
              <View style={styles.chips}>{EXPENSE_CURRENCIES.map(v => chip(v, activeForm.currency === v, () => change('currency', v)))}</View>
              {txt(c.category, styles.label)}
      <View style={styles.chips}>{(mode === 'driver' ? driverCategories : mode === 'forwarder' ? forwarderCategories : clientCategories).map(v =>
                chip(c[categoryKey(v)], activeForm.category === v, () => change('category', v), categoryIcons[v], v))}</View>
              <ExpenseDateField value={activeForm.spent_on} onChange={v => change('spent_on', v)} label={c.date} locale={localeMap[lang]} colors={colors} />
              {txt(c.receipt, styles.label)}
              <View style={styles.row}>{button(c.camera, 'camera', () => pickPhoto(true))}{button(c.gallery, 'image', () => pickPhoto(false))}</View>
              {activeForm.preview && <Image source={{ uri: activeForm.preview }} style={styles.preview} resizeMode="contain" />}
              {(activeForm.has_receipt || activeForm.receipt) && button(c.removePhoto, 'x', () => setForm(old => ({ ...old,
                receipt: null, preview: null, remove_receipt: true, has_receipt: false })))}
              {input(c.comment + ' · ' + c.optional, activeForm.description, v => change('description', v), { multiline: true, maxLength: 500 })}
              {!driver && <><View style={styles.switchRow}>{txt(c.cost, styles.label)}
                <Switch value={activeForm.include_in_cost} onValueChange={v => change('include_in_cost', v)} /></View>
                <View style={styles.switchRow}>{txt(c.recharge, styles.label)}
                  <Switch value={activeForm.recharge} onValueChange={v => change('recharge', v)} /></View>
                {!!activeForm.context && !['general','unassigned'].includes(activeForm.context.kind) && <View style={styles.switchRow}>
                  {txt(c.settleObligation, styles.label)}<Switch value={activeForm.settles_obligation}
                    onValueChange={v => { const options = obligationsFor(activeForm.context, 'outgoing', activeForm.currency);
                      change('settles_obligation', v); change('obligation_id', v && options.length === 1 ? options[0].id : null); }} /></View>}
                {activeForm.settles_obligation && obligationsFor(activeForm.context, 'outgoing', activeForm.currency).length > 0 &&
                  <View style={styles.chips}>{obligationsFor(activeForm.context, 'outgoing', activeForm.currency).map(o =>
                    chip((o.counterparty || c.counterparty) + ' · ' + o.remaining + ' ' + o.currency,
                      activeForm.obligation_id === o.id, () => change('obligation_id', o.id), null, 'expense-obligation-' + o.id))}</View>}</>}
            </>}
            {sheet === 'vehicles' && activeForm?.context?.vehicles?.map(v =>
              button(v.plate || v.id, 'truck', () => { change('vehicle_id', v.id); openSheet('form'); }, false, v.id))}
            {sheet === 'detail' && activeDetail && <>
              {txt(c[categoryKey(activeDetail.category)] || c['income'+String(activeDetail.category||'').charAt(0).toUpperCase()+String(activeDetail.category||'').slice(1)] || activeDetail.category, styles.groupTitle)}
              {txt(money(activeDetail), styles.heroMoney)}{muted(label(activeDetail.context) + ' · ' + (activeDetail.spent_on || activeDetail.movement_on))}
              {!!(activeDetail.description || activeDetail.comment) && txt(activeDetail.description || activeDetail.comment)}
              {activeDetail.kind === 'unassigned' && button(c.link, 'link-2', () => {
                startForm(activeDetail); chooseContext('form');
              }, false, 'workspace-link')}
              {activeDetail.has_receipt && button(c.viewPhoto, 'image', () => viewPhoto(activeDetail))}
              {button(c.edit, 'edit-2', () => activeDetail.type === 'movement'
                ? startPayment(activeDetail.context, activeDetail) : startForm(activeDetail), false, 'workspace-edit')}
              {button(c.remove, 'trash-2', () => setConfirm(true), false, 'workspace-remove')}
            </>}
            {sheet === 'photo' && (photo ? <Image source={{ uri: photo }} style={styles.fullPhoto} resizeMode="contain" /> :
              !sheetError && <ActivityIndicator color={accent} />)}
            {sheet === 'revenue' && activeForm && <>
              {muted(label(activeForm.context))}
              {activeForm.version ? muted(activeForm.direction === 'incoming' ? c.incoming : c.outgoing) :
                <View style={styles.chips}>{['incoming', 'outgoing'].map(v => chip(v === 'incoming' ? c.incoming : c.outgoing,
                  activeForm.direction === v, () => change('direction', v)))}</View>}
              {input(c.amount, activeForm.amount, v => change('amount', v), { keyboardType: 'decimal-pad', maxLength: 16 })}
              {input(c.counterparty, activeForm.counterparty || '', v => change('counterparty', v), { maxLength: 120 })}
              <View style={styles.chips}>{EXPENSE_CURRENCIES.map(v => chip(v, activeForm.currency === v, () => change('currency', v)))}</View>
            </>}
            {sheet === 'movement' && activeForm && <>
              {muted(label(activeForm.context))}{activeForm.version ? muted(activeForm.direction === 'incoming' ? c.incoming : c.outgoing) :
                <View style={styles.chips}>{['incoming', 'outgoing'].map(v => chip(v === 'incoming' ? c.incoming : c.outgoing,
                  activeForm.direction === v, () => { const options = obligationsFor(activeForm.context, v, activeForm.currency);
                    change('direction', v); change('obligation_id', options.length === 1 ? options[0].id : null); }))}</View>}
              {obligationsFor(activeForm.context, activeForm.direction, activeForm.currency).length > 0 && <View style={styles.field}>
                {muted(c.chooseObligation)}<View style={styles.chips}>{obligationsFor(activeForm.context, activeForm.direction, activeForm.currency).map(o =>
                  chip((o.counterparty || c.counterparty) + ' · ' + o.remaining + ' ' + o.currency,
                    activeForm.obligation_id === o.id, () => change('obligation_id', o.id), null, 'payment-obligation-' + o.id))}</View></View>}
              {input(c.amount, activeForm.amount, v => change('amount', v), { keyboardType: 'decimal-pad', maxLength: 16 })}
              {activeForm.direction === 'incoming' && <><Text style={{color:colors.text,fontWeight:'700'}}>{c.category}</Text>
                <View style={styles.chips}>{incomeCategories.map(v => chip(c['income' + v.charAt(0).toUpperCase() + v.slice(1)] || v,
                  activeForm.category === v, () => change('category', v), null, 'income-category-' + v))}</View></>}
              <View style={styles.chips}>{EXPENSE_CURRENCIES.map(v => chip(v, activeForm.currency === v, () => change('currency', v)))}</View>
              <ExpenseDateField value={activeForm.movement_on} onChange={v => change('movement_on', v)} label={c.movementDate} locale={localeMap[lang]} colors={colors} />
              {txt(c.receipt, styles.label)}<View style={styles.row}>{button(c.camera, 'camera', () => pickPhoto(true))}{button(c.gallery, 'image', () => pickPhoto(false))}</View>
              {activeForm.preview && <Image source={{ uri: activeForm.preview }} style={styles.preview} resizeMode="contain" />}
              {(activeForm.has_receipt || activeForm.receipt) && button(c.removePhoto, 'x', () => setForm(old => ({ ...old,
                receipt: null, preview: null, remove_receipt: true, has_receipt: false })))}
              {input(c.paymentComment, activeForm.comment, v => change('comment', v), { multiline: true, maxLength: 500 })}
            </>}
            {!!sheetError && !['form', 'revenue', 'movement'].includes(sheet) && <Text accessibilityRole="alert" style={{ color: colors.error }}>{sheetError}</Text>}
            {busy && !['form', 'revenue', 'movement'].includes(sheet) && <ActivityIndicator color={accent} />}
          </ScrollView>
          {['form', 'revenue', 'movement', 'private-trip', 'vehicle-add'].includes(sheet) && activeForm && <View style={[styles.footer, {
            borderColor: colors.border, backgroundColor: colors.bg, paddingBottom: Math.max(insets.bottom, 12),
          }]}>
            {!!sheetError && <Text accessibilityRole="alert" style={{ color: colors.error }}>{sheetError}</Text>}
            {busy && <ActivityIndicator color={accent} />}
            {button(c.save, 'check', sheet === 'form' ? save : sheet === 'movement' ? savePayment
              : sheet === 'revenue' ? saveRevenue : sheet === 'private-trip' ? savePrivateTrip : saveFinanceVehicle, true,
              sheet === 'form' ? 'workspace-save' : sheet === 'movement' ? 'workspace-save-payment'
                : sheet === 'revenue' ? 'workspace-save-revenue' : sheet === 'private-trip' ? 'workspace-save-private-trip' : 'workspace-save-finance-vehicle')}
          </View>}
        </View>
        {confirm && sheetOwner === owner && <View style={StyleSheet.absoluteFillObject}>
          <AppConfirmModal embedded visible title={c.confirmRemove} cancelLabel={c.cancel} confirmLabel={c.remove}
            destructive onCancel={() => setConfirm(false)} onConfirm={remove} />
        </View>}
      </KeyboardAvoidingView>
    </Modal>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 }, flex: { flex: 1 }, header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10, gap: 10 },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 25, fontWeight: '800', letterSpacing: -0.5 }, content: { padding: 16, gap: 12, paddingBottom: 32 },
  actionButton: { flex: 1, minWidth: 0 },
  tabs: { flexDirection: 'row', borderBottomWidth: 1, borderColor: '#DCE4DE' },
  tab: { minHeight: 44, flex: 1, paddingHorizontal: 3, borderBottomWidth: 2, alignItems: 'center', justifyContent: 'center' },
  periodInput: { minHeight: 46, minWidth: 100, flex: 1, paddingHorizontal: 10, borderWidth: 1, borderRadius: 10 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  categoryReport: { gap: 5 }, barTrack: { height: 7, borderRadius: 4, overflow: 'hidden' },
  barFill: { height: 7, borderRadius: 4 },
  text: { fontSize: 15, lineHeight: 21 }, muted: { fontSize: 13, lineHeight: 19 },
  hero: { padding: 16, borderWidth: 1, borderRadius: 16, gap: 8 },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: 12 }, heroLabel: { fontSize: 18, fontWeight: '700' },
  heroMoney: { fontSize: 27, lineHeight: 35, fontWeight: '800', letterSpacing: -0.5 },
  iconWell: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  button: { minHeight: 46, paddingHorizontal: 14, paddingVertical: 10, borderWidth: 1, borderRadius: 14,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  buttonText: { fontSize: 15, fontWeight: '700', flexShrink: 1, textAlign: 'center' },
  sectionTitle: { marginTop: 6 }, groupTitle: { fontSize: 17, lineHeight: 23, fontWeight: '700' },
  card: { borderWidth: 1, borderRadius: 16, padding: 12, gap: 8 }, groupHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  groupStats: { gap: 3 }, statMoney: { fontSize: 18, fontWeight: '800' },
  groupBody: { borderTopWidth: 1, paddingTop: 10, gap: 8 }, entry: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  entryMoney: { fontWeight: '700', flexShrink: 1 }, label: { fontWeight: '700' },
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.42)' },
  backdrop: { flex: 1 }, sheet: { maxHeight: '92%', borderTopLeftRadius: 26, borderTopRightRadius: 26, borderWidth: 1, overflow: 'hidden' },
  sheetHead: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 4, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sheetTitle: { fontSize: 21, fontWeight: '800', flex: 1 }, sheetContent: { padding: 18, paddingBottom: 32, gap: 12 },
  sheetScroll: { flexGrow: 0, flexShrink: 1 }, footer: { paddingHorizontal: 18, paddingTop: 10, borderTopWidth: 1, gap: 8 },
  field: { gap: 6 }, input: { minHeight: 46, paddingHorizontal: 12, paddingVertical: 9, borderWidth: 1, borderRadius: 12, fontSize: 16 },
  multiline: { minHeight: 70, textAlignVertical: 'top' }, chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 8, borderWidth: 1, borderRadius: 18 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  preview: { width: '100%', height: 130 }, fullPhoto: { width: '100%', height: 350 },
});
