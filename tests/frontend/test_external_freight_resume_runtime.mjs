import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as contact from '../../src/utils/externalFreightContact.js';
import * as cardActions from '../../src/utils/externalFreightCardActions.js';
import * as model from '../../src/utils/externalFreightModel.js';
import { missingPublicationLabel, publicationLabel } from '../../src/utils/listingAge.js';
import * as additionalLocales from '../../src/utils/additionalLocales.js';
import * as languages from '../../src/utils/languages.js';
import { feedSnapshotLabel } from '../../src/utils/feedSnapshotLabel.js';
import { buildExternalFreightShare } from '../../src/utils/externalFreightShare.js';
const require = createRequire(import.meta.url);
const babel = require('@babel/core');
const code = babel.transformSync(readFileSync('src/screens/ExternalFreightFeedScreen.js', 'utf8'), {
  babelrc: false, configFile: false,
  plugins: [require('@babel/plugin-transform-react-jsx'), require('@babel/plugin-transform-modules-commonjs')],
}).code;
const stamp = '2026-10-23T10:00:00Z';
const cards = Array.from({ length: 60 }, (_, i) => ({ id: String(100 - i), status: 'active', source_published_at: stamp, original_text: 'Исходный текст', contacts: [], body_types: [] }));
const tick = () => new Promise(resolve => setImmediate(resolve));
function harness() {
  const slots = [], pending = [], listeners = new Map(), intervals = new Set(), queries = [];
  let cursor = 0, dirty = true, tree, appCallback, calls = 0, fail = false, suspended = false, resolvePending, filterOffset = 0, snapshot = null, feedCards = cards;
  const depsEqual = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const React = {
    createElement: (type, props, ...children) => {
      if (type === 'ScrollView' && props?.horizontal && props.ref) props.ref.current = { scrollTo: ({ x }) => { filterOffset = x; } };
      return { type, props: { ...props, children } };
    },
    useState(initial) { const i = cursor++; if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? initial() : initial }; return [slots[i].value, value => { const next = typeof value === 'function' ? value(slots[i].value) : value; if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; } }]; },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial }; },
    useMemo(fn, deps) { const i = cursor++; if (!slots[i] || !depsEqual(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value; },
    useCallback(fn, deps) { return React.useMemo(() => fn, deps); },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || !depsEqual(slots[i].deps, deps)) { slots[i]?.cleanup?.(); slots[i] = { deps }; pending.push(() => { slots[i].cleanup = fn(); }); } },
  };
  const navigation = { isFocused: () => true, addListener: (name, fn) => { listeners.set(name, fn); return () => listeners.delete(name); }, goBack() {} };
  const native = Object.fromEntries(['ActivityIndicator', 'FlatList', 'Modal', 'KeyboardAvoidingView', 'Pressable', 'ScrollView', 'Text', 'TextInput', 'TouchableOpacity', 'View'].map(name => [name, name]));
  native.Platform = { OS: 'android' }; native.StyleSheet = { create: x => x, hairlineWidth: 1 };
  native.AppState = { currentState: 'active', addEventListener: (_name, fn) => { appCallback = fn; return { remove() {} }; } };
  native.Alert = { alert() {} }; native.Linking = { openURL: async () => {} };
  const mocks = {
    react: React, 'react-native': native, 'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '@expo/vector-icons/Feather': 'Feather', '@expo/vector-icons/FontAwesome5': 'FontAwesome5',
    '../theme/designV1': { useV1Colors: () => ({}) }, 'expo-clipboard': {},
    '../components/externalFreight/ExternalFeedDatePicker': 'DatePicker', '../components/ui/v1/BookmarkButton': 'BookmarkButton',
    '../components/ui/v1/CountryFlag': { __esModule: true, default: 'CountryFlag', isKnownCountryFlag: code => ['CN', 'KZ'].includes(code) },
    '../components/ui/v1/PrimaryButton': 'PrimaryButton', '../components/ui/actions/SecondaryButton': 'SecondaryButton',
    '../utils/externalFreightContact': contact, '../utils/externalFreightCardActions': cardActions,
    '../components/externalFreight/CarrierDirectory': 'CarrierContactCard', '../components/externalFreight/ExternalFeedDescription': 'Description', '../components/ShareModal': 'ShareModal',
    '../config/env': { WEB_URL: 'https://qa2.urtruck.kz' }, '../utils/externalFreightShare': { buildExternalFreightShare },
    '../components/Toast': { useToast: () => ({ toast() {} }) }, '../utils/useI18n': { useI18n: () => ({ lang: 'RU', sp: n => n, t: x => x }) },
    '../utils/ThemeContext': { useTheme: () => ({ theme: {} }) }, '../utils/AuthContext': { useAuth: () => ({ session: { user: { id: 'test-driver', role: 'driver' } } }) },
    '../utils/externalFreightSession': { sessionRole: () => 'driver' }, '../utils/truckConstants': { BODY_TYPES: [] },
    '../utils/countries': { ALL_COUNTRIES: [], getCountryName: x => x }, '../utils/externalFreightModel': model,
    '../utils/listingAge': { missingPublicationLabel, publicationLabel },
    '../utils/feedSnapshotLabel': { feedSnapshotLabel },
    '../utils/additionalLocales.js': additionalLocales, '../utils/languages.js': languages,
    '../utils/externalFreightFeed': { externalFreightAPI: { event() {}, async list(query) {
      calls++;
      queries.push(query);
      if (suspended) await new Promise(resolve => { resolvePending = resolve; });
      if (fail) return { ok: false, error: 'network_error' };
      return { ok: true, items: query.cursor ? feedCards.slice(30) : feedCards.slice(0, 30), total: feedCards.length, next_cursor: query.cursor ? 'older-page' : 'page2', ...(snapshot ? { source_snapshot_at: snapshot } : {}) };
    } } },
  };
  const module = { exports: {} };
  vm.runInNewContext(code, { exports: module.exports, module, require: name => { assert.ok(name in mocks, name); return mocks[name]; }, AbortController, Map, Set, Date, console, setTimeout, clearTimeout,
    setInterval: fn => { intervals.add(fn); return fn; }, clearInterval: fn => intervals.delete(fn) });
  function render() { cursor = 0; dirty = false; tree = module.exports.default({ navigation }); pending.splice(0).forEach(fn => fn()); }
  function nodes() { const all = []; function walk(n) { if (Array.isArray(n)) return n.forEach(walk); if (!n?.props || (n.type === 'Modal' && !n.props.visible)) return; all.push(n); walk(n.props.children); } walk(tree); return all; }
  return {
    async flush() { for (let i = 0; i < 12; i++) { if (dirty) render(); await tick(); } },
    list: () => nodes().find(n => n.type === 'FlatList'), warning: () => nodes().find(n => n.type === 'TouchableOpacity' && n.props.children.some(c => c?.type === 'Text' && c.props.children.some(s => typeof s === 'string' && s.includes('Нет соединения')))),
    focus: () => listeners.get('focus')?.(), blur: () => listeners.get('blur')?.(), app: state => { native.AppState.currentState = state; appCallback(state); },
    poll: () => intervals.forEach(fn => fn()), fail: value => { fail = value; }, suspend: () => { suspended = true; }, release: () => { suspended = false; resolvePending?.(); }, calls: () => calls,
    node: id => nodes().find(n => n.props.testID === id), datePickers: () => nodes().filter(n => n.type === 'DatePicker'),
    filterOffset: value => value === undefined ? filterOffset : (filterOffset = value), pressLabel: label => nodes().find(n => n.props.label === label).props.onPress(),
    setSnapshot: (value, items = cards) => { snapshot = value; feedCards = items; },
    queries, saved: () => nodes().find(n => n.props.testID === 'external-feed-saved-only').props.onPress(),
  };
}

test('равные даты: фоновые первые30 сохраняют ранее загруженные60 и обновляют поля', () => {
  const result = model.mergeLiveFeed(cards, cards.slice(0, 30).map(x => ({ ...x, amount: 500 })), { hasMore: true });
  assert.deepEqual(result.map(x => x.id), cards.map(x => x.id));
  assert.equal(result[0].amount, 500);
});
test('счётчик внешней ленты отражает полный серверный total, а не размер первой страницы', async () => {
  const h = harness(); await h.flush();
  assert.equal(h.list().props.data.length, 30);
  assert.deepEqual(h.node('external-feed-count').props.children, ['Объявлений', ': ', 60]);
});
test('фильтр погрузки передаёт календарный день и сохраняет сортировку публикаций', async () => {
  const h = harness();
  await h.flush();
  const filter = h.node('external-feed-filter-date');
  assert.equal(filter.props.accessibilityLabel, 'Дата погрузки');
  filter.props.onPress();
  await h.flush();
  h.datePickers()[1].props.onChange('16.12.2026');
  await h.flush();
  h.node('external-feed-apply-filters').props.onPress();
  await h.flush();
  const query = h.queries.at(-1);
  assert.equal(query.loading_to, '2026-12-16');
  assert.equal(query.published_to, undefined);
  assert.equal(query.sort, 'newest');
  assert.match(h.node('external-feed-filter-date').props.children[0].props.children[1], /16/);
});
test('подписи фильтра погрузки и готовности переведены на девять языков', () => {
  for (const { code } of languages.LANGUAGES) {
    const cargo = model.loadingFilterLabel(code, 'cargo');
    const vehicle = model.loadingFilterLabel(code, 'vehicle');
    assert.notEqual(cargo, vehicle, code);
    if (code !== 'EN') assert.notEqual(cargo, 'Loading date', code);
  }
  assert.equal(model.isValidLoadingRange({ loading_from: '30.02.2026' }), false);
  assert.equal(model.isValidLoadingRange({ loading_from: '17.12.2026', loading_to: '16.12.2026' }), false);
});
test('активная карточка передаёт адрес и текст в окно «Поделиться»', async () => {
  const h = harness(); await h.flush();
  const card = h.list().props.renderItem({ item: { ...cards[0], kind: 'cargo', origin: 'Алматы', destination: 'Москва' } });
  const description = card.props.children.find(node => node?.type === 'Description');
  assert.ok(description?.props.actions);
  const share = description.props.actions.props.children.find(node => node?.props.testID === "external-feed-share-" + cards[0].id);
  share.props.onPress();
  await h.flush();
  const modal = h.node('external-freight-feed-screen').props.children.find(node => node?.type === 'ShareModal');
  assert.equal(modal.props.url, 'https://qa2.urtruck.kz/');
  assert.match(modal.props.shareText, /Алматы → Москва/);
});
test('хвост не воскрешает закрытую/истёкшую запись и исчезает при полном снимке', () => {
  const current = [...cards.slice(0, 30), { ...cards[30], status: 'closed' }, { ...cards[31], expires_at: '2020-01-01' }, ...cards.slice(32)];
  const result = model.mergeLiveFeed(current, cards.slice(0, 30), { hasMore: true });
  assert.equal(result.length, 58); assert.ok(!result.some(x => x.id === cards[30].id || x.id === cards[31].id));
  assert.equal(model.mergeLiveFeed(cards, cards.slice(0, 20), { hasMore: false }).length, 20);
});
for (const mode of ['focus', 'AppState']) test(`возврат ${mode}: настоящие callbacks сохраняют строку51 и cursor следующей страницы`, async () => {
  const h = harness(); await h.flush(); h.list().props.onEndReached(); await h.flush();
  assert.equal(h.list().props.data.length, 60);
  const anchor = h.list().props.data[50].id;
  h.list().props.onScroll({ nativeEvent: { contentOffset: { y: 1200 }, contentSize: { height: 6000 }, layoutMeasurement: { height: 700 } } });
  if (mode === 'focus') { h.blur(); h.focus(); } else { h.app('background'); h.app('active'); }
  await h.flush();
  assert.equal(h.list().props.data.length, 60);
  assert.equal(h.list().props.data[50].id, anchor);
  assert.equal(h.list().props.maintainVisibleContentPosition.minIndexForVisible, 0);
});
for (const mode of ['focus', 'AppState']) test(`сохранённые: ${mode} сохраняет60 и следующий запрос продолжает после них`, async () => {
  const h = harness(); await h.flush(); h.saved(); await h.flush();
  h.list().props.onEndReached(); await h.flush(); assert.equal(h.list().props.data.length, 60);
  if (mode === 'focus') { h.blur(); h.focus(); } else { h.app('background'); h.app('active'); }
  await h.flush(); assert.equal(h.list().props.data.length, 60);
  assert.equal(h.list().props.data[50].id, cards[50].id);
  h.list().props.onEndReached(); await h.flush();
  assert.equal(h.queries.at(-1).cursor, 'older-page');
});
test('offline polling: warning остаётся во время повторного запроса и исчезает только после успеха', async () => {
  const h = harness(); await h.flush(); h.fail(true); h.poll(); await h.flush();
  assert.ok(h.warning());
  h.suspend(); h.poll(); await h.flush(); assert.ok(h.warning(), 'warning не должен исчезать до ответа');
  h.release(); await h.flush(); assert.ok(h.warning());
  h.fail(false); h.poll(); await h.flush(); assert.equal(h.warning(), undefined); assert.equal(h.list().props.data.length, 30);
});

test('Сброс возвращает полосу к началу после длинных фильтров и горизонтальной прокрутки', async () => {
  const h = harness(); await h.flush();
  h.node('external-feed-filter-origin').props.onPress(); await h.flush();
  h.node('external-feed-location-search').props.onChangeText('Toshkent'); await h.flush();
  h.node('external-feed-apply-filters').props.onPress(); await h.flush();
  h.filterOffset(1000);
  h.node('external-feed-filter-body').props.onPress(); await h.flush();
  h.pressLabel('Сброс'); await h.flush();
  assert.equal(h.filterOffset(), 0, 'полоса не должна оставаться за пределами уменьшенного содержимого');
  assert.equal(h.queries.at(-1).origin, undefined);
});


test('новый снимок заменяет старые страницы и показывает время источника', async () => {
  const h = harness();
  h.setSnapshot('2026-12-06T18:48:00+00:00');
  await h.flush(); h.list().props.onEndReached(); await h.flush();
  assert.equal(h.list().props.data.length, 60);
  assert.match(h.node('external-feed-snapshot').props.children[0], /23:48/);
  const fresh = cards.map(item => ({ ...item, id: `new-${item.id}` }));
  h.setSnapshot('2026-12-06T18:49:00+00:00', fresh);
  h.poll(); await h.flush();
  assert.equal(h.list().props.data.length, 60);
  assert.match(h.node('external-feed-snapshot').props.children[0], /23:48/);
  assert.ok(h.node('external-feed-warning'));
  h.node('external-feed-warning').props.onPress(); await h.flush();
  assert.equal(h.list().props.data.length, 30);
  assert.ok(h.list().props.data.every(item => item.id.startsWith('new-')));
  assert.match(h.node('external-feed-snapshot').props.children[0], /23:49/);
});

test('тот же снимок сохраняет загруженные страницы и предупреждение при ошибке', async () => {
  const h = harness();
  h.setSnapshot('2026-12-06T18:48:00+00:00');
  await h.flush(); h.list().props.onEndReached(); await h.flush();
  h.poll(); await h.flush();
  assert.equal(h.list().props.data.length, 60);
  h.fail(true); h.poll(); await h.flush();
  assert.equal(h.list().props.data.length, 60);
  assert.ok(h.warning());
  assert.match(h.node('external-feed-snapshot').props.children[0], /23:48/);
});


test('карточка внешней ленты связывает флаги с городами и отдельно помечает неизвестную дату публикации', async () => {
  const h = harness();
  await h.flush();
  const item = {
    ...cards[0], origin: 'Хоргос', origin_country: 'CN', destination: 'Алматы', destination_country: 'KZ',
    loading_date: '28 декабря', source_published_at: stamp, amount: 1400, currency: 'USD', price_state: 'known',
  };
  const render = fields => h.list().props.renderItem({ item: { ...item, ...fields } });
  function routePoints(card) {
    const header = card.props.children[0];
    return Array.from(header.props.children[0].props.children).filter(node => typeof node?.type === 'function').map(point => {
      const [flag, label] = point.type(point.props).props.children;
      return [label.props.children[0], flag?.props.code ?? null];
    });
  }
  function text(node) {
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node === 'string') return node;
    return node?.props ? text(node.props.children) : '';
  }
  const complete = render({});
  assert.deepEqual(routePoints(complete), [['Хоргос', 'CN'], ['Алматы', 'KZ']]);
  assert.match(text(complete), /USD/);
  const reverse = render({ origin: 'Усть-Каменогорск', origin_country: 'KZ', destination: 'Ляньюньган', destination_country: 'CN' });
  assert.deepEqual(routePoints(reverse), [['Усть-Каменогорск', 'KZ'], ['Ляньюньган', 'CN']]);
  assert.match(text(complete), /Погрузка: +28 декабря/);
  assert.match(text(complete), /Опубликовано: +\d/);
  const partial = render({ origin: null, origin_country: 'CN', destination_country: null, loading_date: null, ready_text: 'Машина готова', source_published_at: null });
  assert.deepEqual(routePoints(partial), [['Алматы', null]]);
  assert.match(text(partial), /Дата публикации не указана/);
  assert.doesNotMatch(text(partial), /Погрузка|Размещено|→/);
  assert.match(text(partial), /Машина готова/);
});
