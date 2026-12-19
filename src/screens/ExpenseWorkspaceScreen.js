import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Image, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import Feather from '@expo/vector-icons/Feather';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { useAuth } from '../utils/AuthContext';
import { useI18n } from '../utils/useI18n';
import { useV1Colors } from '../theme/designV1';
import { workspaceAPI } from '../utils/expenseWorkspaceAPI';
import { getWorkspaceCopy } from '../utils/expenseWorkspaceCopy';
import { EXPENSE_CURRENCIES, localExpenseDate, newExpenseClientId, parseExpenseAmount, validExpenseDate } from '../utils/expenseModel';
import AppConfirmModal from '../components/ui/AppConfirmModal';
import ExpenseDateField from '../components/ExpenseDateField';

const driverCategories = ['fuel', 'border', 'parking', 'lodging', 'food', 'repair', 'wash', 'daily', 'other'];
const clientCategories = ['freight', 'customs', 'warehouse', 'handling', 'insurance', 'documents', 'other'];
const categoryIcons = { fuel: 'droplet', border: 'flag', parking: 'map-pin', lodging: 'home', food: 'coffee',
  repair: 'tool', wash: 'wind', daily: 'calendar', other: 'more-horizontal', freight: 'truck', customs: 'file-text',
  warehouse: 'archive', handling: 'package', insurance: 'shield', documents: 'file' };
const categoryKey = key => 'cat' + key.charAt(0).toUpperCase() + key.slice(1);
const contextKey = ctx => ctx.kind + ':' + (ctx.id || '');
const general = { kind: 'general', id: null, label: '', vehicles: [] };
const unassigned = { kind: 'unassigned', id: null, label: '', vehicles: [] };
const localeMap = { RU: 'ru-RU', KK: 'kk-KZ', EN: 'en-US', ZH: 'zh-CN', TR: 'tr-TR', UZ: 'uz-UZ', KY: 'ky-KG', TG: 'tg-TJ', BE: 'be-BY' };
const icons = { trip: 'truck', cargo: 'package', deal: 'file-text', general: 'layers', unassigned: 'link-2' };

export default function ExpenseWorkspaceScreen({ navigation, route }) {
  const { session } = useAuth();
  const { lang } = useI18n();
  const c = getWorkspaceCopy(lang);
  const colors = useV1Colors();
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
  const scope = useRef(0);
  const choicesScope = useRef(0);
  const busyRef = useRef(false);
  const activeOwner = useRef(owner);
  activeOwner.current = owner;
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
  const failure = result => result?.status === 409 ? c.changed : c.network;
  const alive = (epoch, who) => scope.current === epoch && activeOwner.current === who;
  const load = useCallback(async () => {
    if (!allowed) return;
    const epoch = ++scope.current;
    choicesScope.current += 1;
    setLoading(true); setError('');
    const [summary, resolved] = await Promise.all([
      workspaceAPI.summary(), fixedDeal ? workspaceAPI.resolveDeal(fixedDeal) : Promise.resolve(null),
    ]);
    if (!alive(epoch, owner)) return;
    setLoading(false);
    if (!summary.ok || (fixedDeal && !resolved?.ok)) {
      setError(failure(!summary.ok ? summary : resolved)); return;
    }
    setData({ ...summary, owner });
    if (fixedDeal) setFilter(resolved.context);
    setExpanded({}); setPages({});
  // The active scope prevents older requests from updating a different account.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed, owner, fixedDeal, lang]);
  useFocusEffect(useCallback(() => {
    setSheet(null); setForm(null); setDetail(null); setPhoto(null); setConfirm(false); setFilter(null);
    setData(null); setExpanded({}); setPages({}); setVisibleGroups(20);
    load();
    return () => { scope.current += 1; choicesScope.current += 1; };
  }, [load]));

  const openSheet = type => { setSheetOwner(owner); setSheetError(''); setSheet(type); };
  const closeSheet = () => {
    if (busyRef.current) return;
    choicesScope.current += 1;
    if (confirm) { setConfirm(false); return; }
    if (sheet === 'vehicles' || (sheet === 'contexts' && purpose === 'form')) setSheet('form');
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
      category: item?.category || (driver ? 'fuel' : 'freight'), spent_on: item?.spent_on || localExpenseDate(),
      description: item?.description || '', include_in_cost: item?.include_in_cost ?? true,
      recharge: item?.recharge ?? false, has_receipt: item?.has_receipt || false, receipt: null, remove_receipt: false });
    openSheet('form');
  };
  const loadChoices = async (q = '', offset = 0) => {
    const token = ++choicesScope.current;
    const epoch = scope.current;
    setChoiceLoading(true); setSheetError('');
    const result = await workspaceAPI.contexts(q, offset);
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
    setForm(old => ({ ...old, context: ctx, vehicle_id: ctx?.vehicles?.length === 1 ? ctx.vehicles[0].id : null }));
    openSheet('form');
  };
  const loadGroup = async (ctx, append = false) => {
    const key = contextKey(ctx), epoch = scope.current;
    const offset = append ? pages[key]?.next : 0;
    if (append && offset == null) return;
    setPages(old => ({ ...old, [key]: { ...old[key], loading: true } }));
    const result = await workspaceAPI.entries(ctx.kind, ctx.id, offset || 0);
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
      include_in_cost: driver ? true : f.include_in_cost, recharge: driver ? false : f.recharge,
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
      const result = await workspaceAPI.remove(activeDetail.id, activeDetail.version);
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
    const result = await workspaceAPI.receipt(item.id);
    if (!alive(epoch, owner)) return;
    if (!result.ok) { setSheetError(failure(result)); return; }
    setPhoto('data:' + result.mime + ';base64,' + result.data);
  };
  const startRevenue = (ctx, rev = null) => {
    if (!ctx || ['general', 'unassigned'].includes(ctx.kind)) return;
    setForm({ owner, context: ctx, amount: rev?.amount || '', currency: rev?.currency || 'KZT', version: rev?.version });
    openSheet('revenue');
  };
  const saveRevenue = async () => {
    if (!activeForm || busyRef.current) return;
    const amount = parseExpenseAmount(activeForm.amount);
    if (!amount) { setSheetError(c.invalid); return; }
    const epoch = scope.current; busyRef.current = true; setBusy(true);
    try {
      const result = await workspaceAPI.revenue({ kind: activeForm.context.kind, context_id: activeForm.context.id,
        amount, currency: activeForm.currency, ...(activeForm.version ? { version: activeForm.version } : {}) });
      if (!alive(epoch, owner)) return;
      if (!result.ok) { setSheetError(failure(result)); return; }
      setSheet(null); setForm(null); await load();
    } finally { busyRef.current = false; setBusy(false); }
  };
  const accent = colors.driver;
  const txt = (value, style) => <Text style={[styles.text, { color: colors.text }, style]}>{value}</Text>;
  const muted = value => <Text style={[styles.muted, { color: colors.textMuted }]}>{value}</Text>;
  const button = (title, icon, action, primary = false, testID) => (
    <Pressable key={testID} accessibilityRole="button" testID={testID} disabled={busy} onPress={action}
      style={[styles.button, { borderColor: primary ? accent : colors.border, backgroundColor: primary ? accent : colors.surface }]}>
      {icon && <Feather name={icon} size={18} color={primary ? '#fff' : accent} />}
      <Text style={[styles.buttonText, { color: primary ? '#fff' : colors.text }]}>{title}</Text>
    </Pressable>
  );
  const chip = (title, selected, action, icon, id) => (
    <Pressable key={id || title} accessibilityRole="button" accessibilityState={{ selected }} onPress={action} disabled={busy}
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
    : sheet === 'detail' ? c.records : sheet === 'photo' ? c.receipt : sheet === 'vehicles' ? c.vehicle : c.setRevenue;
  return <SafeAreaView style={[styles.safe, { backgroundColor: colors.bg }]}>
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel={c.back} onPress={() => navigation.goBack()} style={styles.back}>
        <Feather name="arrow-left" size={25} color={colors.text} />
      </Pressable>
      <View style={styles.flex}>{txt(c.title, styles.title)}</View>
    </View>
    {!allowed ? muted(c.privateDriver) : <ScrollView contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading && !!current} onRefresh={load} tintColor={accent} />}>
      <View style={[styles.hero, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <View style={styles.heroTop}><View style={[styles.iconWell, { backgroundColor: colors.driverSoft }]}>
          <Feather name="pie-chart" size={22} color={accent} /></View><View style={styles.flex}>
          {muted(c.total)}{txt(label(filter), styles.heroLabel)}</View></View>
        {loading && !current ? <ActivityIndicator color={accent} /> : (filter
          ? groupList.find(g => contextKey(g.context) === contextKey(filter))?.totals || []
          : current?.totals || []).map(t => <Text key={t.currency} style={[styles.heroMoney, { color: colors.text }]}>{money(t)}</Text>)}
        {muted(c.records + ' · ' + (filter ? groupList.find(g => contextKey(g.context) === contextKey(filter))?.count || 0 : current?.count || 0))}
      </View>
      {muted(driver ? c.privateDriver : c.privateClient)}
      {!fixedDeal && button(label(filter), 'sliders', () => chooseContext('filter'))}
      {button(c.add, 'plus', () => showAdd(null), true, 'workspace-add')}
      {!driver && <View>{button(c.setRevenue, 'edit-2', () => {
        if (filter && !['general', 'unassigned'].includes(filter.kind)) {
          const existing = groupList.find(g => contextKey(g.context) === contextKey(filter));
          startRevenue(filter, existing?.revenue);
        } else chooseContext('revenue');
      })}</View>}
      {!!error && <View>{muted(error)}{button(c.retry, 'refresh-cw', load)}</View>}
      <View style={styles.sectionTitle}>{txt(c.records, styles.groupTitle)}</View>
      {!loading && !error && !groups.length && muted(c.empty)}
      {groups.slice(0, visibleGroups).map(card)}
      {groups.length > visibleGroups && button(c.more, 'chevron-down', () => setVisibleGroups(n => n + 20))}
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
              {purpose === 'filter' && button(driver ? c.allDriver : c.allClient, 'layers', () => selectContext(null))}
              {purpose !== 'revenue' && button(c.general, 'layers', () => selectContext(general))}
              {purpose === 'filter' && button(c.unassigned, 'link-2', () => selectContext(unassigned))}
              {choices.items.map(ctx => button(label(ctx) + (ctx.vehicles?.[0]?.plate ? ' · ' + ctx.vehicles[0].plate : ''), icons[ctx.kind], () => selectContext(ctx), false, contextKey(ctx)))}
              {choiceLoading && <ActivityIndicator color={accent} />}
              {!choiceLoading && !choices.items.length && muted(c.noRecords)}
              {choices.next != null && button(c.more, 'chevron-down', () => loadChoices(choices.q, choices.next))}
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
              <View style={styles.chips}>{(driver ? driverCategories : clientCategories).map(v =>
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
                  <Switch value={activeForm.recharge} onValueChange={v => change('recharge', v)} /></View></>}
            </>}
            {sheet === 'vehicles' && activeForm?.context?.vehicles?.map(v =>
              button(v.plate || v.id, 'truck', () => { change('vehicle_id', v.id); openSheet('form'); }, false, v.id))}
            {sheet === 'detail' && activeDetail && <>
              {txt(c[categoryKey(activeDetail.category)] || activeDetail.category, styles.groupTitle)}
              {txt(money(activeDetail), styles.heroMoney)}{muted(label(activeDetail.context) + ' · ' + activeDetail.spent_on)}
              {!!activeDetail.description && txt(activeDetail.description)}
              {activeDetail.kind === 'unassigned' && button(c.link, 'link-2', () => {
                startForm(activeDetail); chooseContext('form');
              }, false, 'workspace-link')}
              {activeDetail.has_receipt && button(c.viewPhoto, 'image', () => viewPhoto(activeDetail))}
              {button(c.edit, 'edit-2', () => startForm(activeDetail), false, 'workspace-edit')}
              {button(c.remove, 'trash-2', () => setConfirm(true), false, 'workspace-remove')}
            </>}
            {sheet === 'photo' && (photo ? <Image source={{ uri: photo }} style={styles.fullPhoto} resizeMode="contain" /> :
              !sheetError && <ActivityIndicator color={accent} />)}
            {sheet === 'revenue' && activeForm && <>
              {muted(label(activeForm.context))}
              {input(c.amount, activeForm.amount, v => change('amount', v), { keyboardType: 'decimal-pad', maxLength: 16 })}
              <View style={styles.chips}>{EXPENSE_CURRENCIES.map(v => chip(v, activeForm.currency === v, () => change('currency', v)))}</View>
            </>}
            {!!sheetError && !['form', 'revenue'].includes(sheet) && <Text accessibilityRole="alert" style={{ color: colors.error }}>{sheetError}</Text>}
            {busy && !['form', 'revenue'].includes(sheet) && <ActivityIndicator color={accent} />}
          </ScrollView>
          {['form', 'revenue'].includes(sheet) && activeForm && <View style={[styles.footer, {
            borderColor: colors.border, backgroundColor: colors.bg, paddingBottom: Math.max(insets.bottom, 12),
          }]}>
            {!!sheetError && <Text accessibilityRole="alert" style={{ color: colors.error }}>{sheetError}</Text>}
            {busy && <ActivityIndicator color={accent} />}
            {button(c.save, 'check', sheet === 'form' ? save : saveRevenue, true,
              sheet === 'form' ? 'workspace-save' : 'workspace-save-revenue')}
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
  text: { fontSize: 15, lineHeight: 21 }, muted: { fontSize: 13, lineHeight: 19 },
  hero: { padding: 18, borderWidth: 1, borderRadius: 22, gap: 8 },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: 12 }, heroLabel: { fontSize: 18, fontWeight: '700' },
  heroMoney: { fontSize: 27, lineHeight: 35, fontWeight: '800', letterSpacing: -0.5 },
  iconWell: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  button: { minHeight: 46, paddingHorizontal: 14, paddingVertical: 10, borderWidth: 1, borderRadius: 14,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  buttonText: { fontSize: 15, fontWeight: '700', flexShrink: 1, textAlign: 'center' },
  sectionTitle: { marginTop: 6 }, groupTitle: { fontSize: 17, lineHeight: 23, fontWeight: '700' },
  card: { borderWidth: 1, borderRadius: 19, padding: 14, gap: 9 }, groupHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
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
