import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as model from '../../src/utils/expenseModel.js';
import { getWorkspaceCopy } from '../../src/utils/expenseWorkspaceCopy.js';
const require = createRequire(import.meta.url);
const babel = require('@babel/core');
const code = babel.transformSync(readFileSync('src/screens/ExpenseWorkspaceScreen.js', 'utf8'), {
  babelrc: false, configFile: false,
  plugins: [require('@babel/plugin-transform-react-jsx'), require('@babel/plugin-transform-modules-commonjs')],
}).code;
const tick = () => new Promise(resolve => setImmediate(resolve));
const sameDeps = (a, b) => a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
const trip = { kind: 'trip', id: 't1', label: 'Иу → Алматы', date: '2026-12-19', vehicles: [{ id: 'v1', plate: 'A123' }] };
const cargo = { kind: 'cargo', id: 'c1', label: 'Иу → Москва', date: '2026-12-19', vehicles: [] };
function harness(initial = { id: 'driver', role: 'driver' }, route = {}) {
  let user = initial, slot = 0, refSlot = 0, effectSlot = 0, hookSlot = 0, callbackSlot = 0, dirty = true, tree;
  const state = [], refs = [], effects = [], hookEffects = [], callbacks = [], pending = [], calls = [], storageCalls = [];
  const handlers = {
    summary: async () => ({ ok: true, groups: [], totals: [], count: 0 }),
    contexts: async () => ({ ok: true, contexts: [user.role === 'driver' ? trip : cargo], next_offset: null }),
    resolveDeal: async () => ({ ok: true, context: trip }),
    entries: async () => ({ ok: true, expenses: [], next_offset: null }),
    save: async () => ({ ok: true }), remove: async () => ({ ok: true }), movements: async () => ({ ok:true, movements:[], next_offset:null }),
    journal: async () => ({ ok:true, journal:[], next_offset:null }),
    vehicles: async () => ({ ok:true, vehicles:[{id:'v1',country:'KZ',plate:'A123',make:'Volvo'}] }),
    saveVehicle: async body => ({ ok:true, vehicle:{id:'v2',country:body.country,plate:body.license_plate,make:body.make,private:true} }),
    privateTrip: async body => ({ ok:true, context:{kind:'trip',id:'finance-t1',label:body.from_city+' → '+body.to_city,
      date:body.trip_on,private:true,vehicles:[{id:body.vehicle_id,plate:'A123'}]} }),
    obligation: async () => ({ ok:true }), saveMovement: async () => ({ ok:true }),
    receipt: async () => ({ ok: true, mime: 'image/jpeg', data: 'YWJj' }), revenue: async () => ({ ok: true }),
  };
  const api = Object.fromEntries(Object.keys(handlers).map(name => [name, (...args) => {
    calls.push({ name, args }); return handlers[name](...args);
  }]));
  const React = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    Fragment: 'Fragment', useCallback: (f, deps = []) => { const i = callbackSlot++, old = callbacks[i];
      if (!old || !sameDeps(old.deps, deps)) callbacks[i] = { deps, value:f }; return callbacks[i].value; },
    useEffect: (f, deps = []) => { const i = hookSlot++, old = hookEffects[i];
      if (!old || !sameDeps(old.deps, deps)) {
        old?.cleanup?.(); hookEffects[i] = { deps }; pending.push(() => { hookEffects[i].cleanup = f(); });
      } },
    useState: initialValue => { const i = slot++; if (!(i in state)) state[i] = initialValue;
      return [state[i], value => { state[i] = typeof value === 'function' ? value(state[i]) : value; dirty = true; }]; },
    useRef: initialValue => { const i = refSlot++; return refs[i] ?? (refs[i] = { current: initialValue }); },
  };
  const native = Object.fromEntries(['View','Text','Pressable','TextInput','ScrollView','Modal','ActivityIndicator',
    'KeyboardAvoidingView','RefreshControl','Image','Switch'].map(k => [k,k]));
  native.StyleSheet = { create: s => s, absoluteFillObject: {} }; native.Platform = { OS: 'ios' };
  const mocks = { react: React, 'react-native': native, 'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({ bottom: 0 }) },
    '@react-navigation/native': { useIsFocused: () => true, useFocusEffect: f => {
      const i = effectSlot++, deps = [user?.id, user?.role]; const old = effects[i];
      if (!old || JSON.stringify(old.deps) !== JSON.stringify(deps)) {
        old?.cleanup?.(); effects[i] = { deps }; pending.push(() => { effects[i].cleanup = f(); });
      }
    } }, '@expo/vector-icons/Feather': 'Feather',
    'expo-image-picker': { requestCameraPermissionsAsync: async () => ({ granted: true }),
      requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
      launchCameraAsync: async () => ({ canceled: false, assets: [{ uri: 'file://photo', width: 100 }] }),
      launchImageLibraryAsync: async () => ({ canceled: true }) },
    'expo-image-manipulator': { SaveFormat: { JPEG: 'jpeg' }, manipulateAsync: async () => ({ uri: 'file://photo', base64: 'YWJj' }) },
    '../utils/AuthContext': { useAuth: () => ({ session: { user } }) },
    '../utils/useI18n': { useI18n: () => ({ lang: 'RU' }) },
    '../theme/designV1': { useV1Colors: () => ({ text: '#000', textMuted: '#555', surface: '#fff', border: '#ddd',
      bg: '#fafafa', driver: '#168759', driverSoft: '#e8f6ef', error: '#c00' }) },
    '../utils/expenseWorkspaceAPI': { workspaceAPI: api }, '../utils/expenseWorkspaceCopy': { getWorkspaceCopy },
    '../utils/storage': { storage: { get: async key => { storageCalls.push({ operation:'get', key }); return null; },
      set: async (key, value) => { storageCalls.push({ operation:'set', key, value }); } } },
    '../utils/expenseModel': model, '../components/ui/AppConfirmModal': 'ConfirmModal', '../components/ExpenseDateField': 'ExpenseDateField',
  };
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, require: name => {
    assert.ok(name in mocks, name); return mocks[name];
  }, Map, console, Date, Intl });
  function render() { slot = 0; refSlot = 0; effectSlot = 0; hookSlot = 0; callbackSlot = 0; dirty = false;
    tree = module.exports.default({ navigation: { goBack() {} }, route }); pending.splice(0).forEach(f => f()); }
  function nodes() { const out = []; function walk(n) {
    if (Array.isArray(n)) { n.forEach(walk); return; } if (!n?.props) return;
    if (n.type === 'Modal' && !n.props.visible) return; out.push(n); walk(n.props.children); walk(n.props.refreshControl);
  } walk(tree); return out; }
  const node = id => { const n = nodes().find(x => x.props.testID === id); assert.ok(n, id); return n; };
  const button = label => {
    const text = nodes().find(n => n.type === 'Text' && n.props.children.includes(label));
    const parent = nodes().find(n => n.type === 'Pressable' && n.props.children.includes(text));
    assert.ok(parent, label); return parent;
  };
  return { handlers, calls, storageCalls, nodes, node, button, setUser: u => { user = u; dirty = true; },
    async flush() { for (let i = 0; i < 10; i++) { if (dirty) render(); await tick(); } } };
}
test('все девять языков содержат полный набор подписей', () => {
  const keys = Object.keys(getWorkspaceCopy('RU'));
  for (const lang of ['RU','KK','EN','ZH','TR','UZ','KY','TG','BE']) {
    const copy = getWorkspaceCopy(lang);
    assert.deepEqual(Object.keys(copy), keys); assert.ok(Object.values(copy).every(v => typeof v === 'string' && v.length));
  }
});
test('режим финансов сохраняется отдельно для аккаунта и роли', async () => {
  const h = harness({ id:'shipper', role:'client' }); await h.flush();
  h.node('workspace-mode-forwarder').props.onPress(); await h.flush();
  assert.ok(h.storageCalls.some(x => x.operation === 'get' && x.key === 'ur_finance_mode_shipper_client'));
  assert.ok(h.storageCalls.some(x => x.operation === 'set' && x.key === 'ur_finance_mode_shipper_client' && x.value === 'forwarder'));
});
test('выбор рейса, чек и безопасный повтор после ошибки', async () => {
  const h = harness(); await h.flush();
  h.node('workspace-add').props.onPress(); await h.flush();
  h.node('trip:t1').props.onPress(); await h.flush();
  h.node('workspace-input-Сумма').props.onChangeText('1250,50'); await h.flush();
  h.button('Камера').props.onPress(); await h.flush();
  h.handlers.save = async () => ({ ok: false, status: 0 });
  await h.node('workspace-save').props.onPress(); await h.flush();
  h.handlers.save = async () => ({ ok: true });
  await h.node('workspace-save').props.onPress(); await h.flush();
  const bodies = h.calls.filter(c => c.name === 'save').map(c => c.args[0]);
  assert.equal(bodies.length, 2); assert.equal(bodies[0].client_id, bodies[1].client_id);
  assert.equal(bodies[0].context_id, 't1'); assert.equal(bodies[0].vehicle_id, 'v1');
  assert.equal(bodies[0].amount, '1250.50'); assert.equal(bodies[0].receipt.mime, 'image/jpeg');
});
test('группы открываются по запросу и расходы доступны для изменения', async () => {
  const h = harness(); const item = { id:'e1', version:1, context:trip, category:'fuel', amount:'10.00',
    currency:'KZT', spent_on:'2026-12-19', vehicle_id:'v1', has_receipt:true };
  h.handlers.summary = async () => ({ ok:true, groups:[{ context:trip, count:1, receipt_count:1,
    totals:[{ amount:'10.00', currency:'KZT' }] }], totals:[{ amount:'10.00', currency:'KZT' }], count:1 });
  h.handlers.entries = async () => ({ ok:true, expenses:[item], next_offset:null });
  await h.flush(); assert.equal(h.calls.filter(c => c.name === 'entries').length, 0);
  h.node('workspace-group-trip:t1').props.onPress(); await h.flush();
  h.node('workspace-entry-e1').props.onPress(); await h.flush();
  h.button('Посмотреть чек').props.onPress(); await h.flush(); h.node('workspace-close').props.onPress(); await h.flush();
  h.node('workspace-edit').props.onPress(); await h.flush();
  assert.equal(h.node('workspace-input-Сумма').props.value, '10.00');
});
test('грузоотправитель сохраняет ставку и не видит ответ прежнего аккаунта', async () => {
  const h = harness({ id:'shipper', role:'client' });
  h.handlers.summary = async () => ({ ok:true, groups:[{ context:cargo, count:0, receipt_count:0, totals:[],
    revenue:null, margin:null }], totals:[], count:0 });
  await h.flush(); h.node('workspace-group-cargo:c1').props.onPress(); await h.flush();
  h.node('workspace-set-group-revenue').props.onPress(); await h.flush();
  h.node('workspace-input-Сумма').props.onChangeText('100'); await h.flush();
  await h.node('workspace-save-revenue').props.onPress(); await h.flush();
  const savedRate = h.calls.find(c => c.name === 'obligation').args[0];
  assert.equal(savedRate.context_id, 'c1');
  assert.equal(savedRate.direction, 'incoming');
  let reply; h.handlers.summary = () => new Promise(resolve => { reply = resolve; });
  const refresh = h.nodes().find(n => n.type === 'RefreshControl'); refresh.props.onRefresh();
  h.handlers.summary = async () => ({ ok:true, groups:[], totals:[], count:0 });
  h.setUser({ id:'other', role:'driver' }); await h.flush();
  reply({ ok:true, groups:[{ context:cargo, count:1, totals:[] }], totals:[], count:1 });
  await h.flush(); assert.ok(!h.nodes().some(n => n.props.testID === 'workspace-group-cargo:c1'));
});

test('старый расход без привязки можно связать с рейсом', async () => {
  const h = harness();
  const context = { kind:'unassigned', id:null, label:'', vehicles:[] };
  const item = { id:'old', kind:'unassigned', context, version:1, category:'food', amount:'15.00',
    currency:'KZT', spent_on:'2026-12-19', has_receipt:false };
  h.handlers.summary = async () => ({ ok:true, groups:[{ context, count:1, receipt_count:0,
    totals:[{ amount:'15.00', currency:'KZT' }] }], totals:[], count:1 });
  h.handlers.entries = async () => ({ ok:true, expenses:[item], next_offset:null });
  await h.flush(); h.node('workspace-group-unassigned:').props.onPress(); await h.flush();
  h.node('workspace-entry-old').props.onPress(); await h.flush();
  h.node('workspace-link').props.onPress(); await h.flush();
  h.node('trip:t1').props.onPress(); await h.flush();
  await h.node('workspace-save').props.onPress(); await h.flush();
  const body = h.calls.find(c => c.name === 'save');
  assert.equal(body.args[0].context_id, 't1'); assert.equal(body.args[1], 'old'); assert.equal(body.args[0].version, 1);
});

test('+Доход записывает факт без обязательства; согласованная ставка и платёж независимы', async () => {
  const h = harness({ id: 'shipper', role: 'client' }); await h.flush();
  h.node('workspace-add-income').props.onPress(); await h.flush();
  h.node('cargo:c1').props.onPress(); await h.flush();
  h.node('workspace-input-Сумма').props.onChangeText('800'); await h.flush();
  await h.node('workspace-save-payment').props.onPress(); await h.flush();
  const income = h.calls.find(c => c.name === 'saveMovement').args[0];
  assert.equal(income.direction, 'incoming'); assert.equal(income.amount, '800.00');
  assert.equal(income.context_id, 'c1'); assert.equal(h.calls.some(c => c.name === 'obligation'), false);
  h.button('Указать ставку').props.onPress(); await h.flush();
  h.node('cargo:c1').props.onPress(); await h.flush();
  h.node('workspace-input-Сумма').props.onChangeText('1000'); await h.flush();
  await h.node('workspace-save-revenue').props.onPress(); await h.flush();
  const obligation = h.calls.find(c => c.name === 'obligation').args[0];
  assert.equal(obligation.direction, 'incoming'); assert.equal(obligation.amount, '1000.00');
  h.node('workspace-tab-payments').props.onPress(); await h.flush();
  h.node('workspace-add-payment').props.onPress(); await h.flush(); h.node('cargo:c1').props.onPress(); await h.flush();
  h.button('Получение').props.onPress(); await h.flush();
  h.node('workspace-input-Сумма').props.onChangeText('200'); await h.flush();
  await h.node('workspace-save-payment').props.onPress(); await h.flush();
  const movement = h.calls.filter(c => c.name === 'saveMovement').at(-1).args[0];
  assert.equal(movement.direction, 'incoming'); assert.equal(movement.amount, '200.00');
  assert.equal(movement.context_id, 'c1');
});

test('смена фильтра сохраняет контекст и не публикует устаревший ответ', async () => {
  const h = harness(); let stale;
  let summaries = 0;
  h.handlers.summary = () => ++summaries === 1
    ? new Promise(resolve => { stale = resolve; })
    : Promise.resolve({ ok:true, groups:[], totals:[], count:0 });
  await h.flush();
  h.node('workspace-filter').props.onPress(); await h.flush();
  h.node('trip:t1').props.onPress(); await h.flush();
  assert.ok(h.calls.some(call => call.name === 'summary' && call.args[0].context_id === 't1'));
  stale({ ok:true, groups:[{ context:trip, count:999, totals:[] }], totals:[], count:999 });
  await h.flush();
  assert.deepEqual(h.nodes().find(n => n.props.testID === 'workspace-filter').props.children[1].props.children, [trip.label]);
  assert.equal(h.nodes().some(n => n.props.testID === 'workspace-group-trip:t1' &&
    n.props.children.some(child => child?.props?.children === '999')), false);
});

test('дневник показывает хронологию расходов и платежей из общего журнала', async () => {
  const h = harness();
  h.handlers.journal = async () => ({ ok:true, journal:[
    { type:'movement', id:'m1', context:trip, direction:'incoming', amount:'8.00', currency:'USD', date:'2026-12-19', category:'advance' },
    { type:'expense', id:'e1', context:trip, direction:'outgoing', amount:'5.00', currency:'USD', date:'2026-12-18', category:'fuel' },
  ], next_offset:null });
  await h.flush();
  assert.ok(h.node('workspace-journal-movement-m1'));
  assert.ok(h.node('workspace-journal-expense-e1'));
  h.node('workspace-journal-expense-e1').props.onPress(); await h.flush();
  assert.equal(h.node('workspace-input-Сумма').props.value, '5.00');
});

test('личный финансовый рейс принимает существующую машину и не использует marketplace create', async () => {
  const h = harness(); await h.flush();
  h.node('workspace-tab-contexts').props.onPress(); await h.flush();
  h.node('workspace-add-private-trip').props.onPress(); await h.flush();
  h.node('workspace-input-Откуда').props.onChangeText('Иу');
  h.node('workspace-input-Куда').props.onChangeText('Астана'); await h.flush();
  h.button('Выбрать машину').props.onPress(); await h.flush();
  h.node('finance-vehicle-v1').props.onPress(); await h.flush();
  h.node('workspace-input-Ставка').props.onChangeText('2400'); await h.flush();
  await h.node('workspace-save-private-trip').props.onPress(); await h.flush();
  const saved = h.calls.find(call => call.name === 'privateTrip');
  assert.equal(saved.args[0].vehicle_id, 'v1'); assert.equal(saved.args[0].from_city, 'Иу');
  assert.ok(saved.args[0].client_id); assert.equal(h.calls.some(call => call.name.includes('marketplace')), false);
});

test('из книжки открывается день и режим старой записи без перезаписи предпочтений', async () => {
  const h = harness(undefined, { name: 'AdvancedFinance', params: { spentOn: '2024-02-01', expenseMode: 'forwarder' } });
  await h.flush();
  const calls = h.calls.filter(c => c.name === 'summary');
  assert.ok(calls.length);
  for (const { args: [filters] } of calls) {
    assert.equal(filters.mode, 'forwarder');
    assert.equal(filters.from_date, '2024-02-01');
    assert.equal(filters.to_date, '2024-02-01');
  }
  assert.equal(h.storageCalls.length, 0);
  h.setUser({ id: 'shipper', role: 'client' });
  await h.flush();
  const next = h.calls.filter(c => c.name === 'summary').at(-1).args[0];
  assert.equal(next.mode, 'client');
  assert.notEqual(next.from_date, '2024-02-01');
});
