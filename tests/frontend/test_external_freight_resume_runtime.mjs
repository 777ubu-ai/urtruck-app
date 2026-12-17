import * as localeHelpers from '../../src/utils/additionalLocales.js';
import * as navCopy from '../../src/utils/navigationFeedCopy.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as model from '../../src/utils/externalFreightModel.js';
import * as keyboardLayout from '../../src/utils/externalFeedKeyboardLayout.js';
import * as listingAge from '../../src/utils/listingAge.js';
// Проверяем реальный resolver с явно заданным публичным release origin.
const previousPublicOrigin = process.env.EXPO_PUBLIC_WEB_URL;
process.env.EXPO_PUBLIC_WEB_URL = 'https://urtruck.kz';
const env = await import('../../src/config/env.js?ios110-release-contract');
if (previousPublicOrigin === undefined) delete process.env.EXPO_PUBLIC_WEB_URL;
else process.env.EXPO_PUBLIC_WEB_URL = previousPublicOrigin;
import * as share from '../../src/utils/externalFreightShare.js';
import * as contact from '../../src/utils/externalFreightContact.js';
import * as cardActions from '../../src/utils/externalFreightCardActions.js';
const require = createRequire(import.meta.url);
const babel = require('@babel/core');
const code = babel.transformSync(readFileSync('src/screens/ExternalFreightFeedScreen.js', 'utf8'), {
  babelrc: false, configFile: false,
  plugins: [require('@babel/plugin-transform-react-jsx'), require('@babel/plugin-transform-modules-commonjs')],
}).code;
const stamp = '2026-10-23T10:00:00Z';
const cards = Array.from({ length: 60 }, (_, i) => ({ id: String(100 - i), status: 'active', source_published_at: stamp, original_text: 'Исходный текст', contacts: [], body_types: [] }));
const tick = () => new Promise(resolve => setImmediate(resolve));
function harness({ role = 'driver', fixtures = cards, pageFor = null, platform = 'android', lang = 'RU', countReply = role === 'driver' ? { ok: true, kind: 'cargo', count: 60, offer_count: 60, carrier_count: 0 } : { ok: false, status: 404 }, listCounts = null, countPagePending = null } = {}) {
  const opened = [], copied = [], scrollOffsets = [], keyboardListeners = new Map();
  const slots = [], pending = [], listeners = new Map(), intervals = new Map(), queries = [];
  let cursor = 0, dirty = true, tree, appCallback, calls = 0, fail = false, suspended = false, resolvePending, filterOffset = 0;
  let elapsed = 0;
  const depsEqual = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const React = {
    createElement: (type, props, ...children) => {
      if (type === 'SafeAreaView' && props?.ref) props.ref.current = { measureInWindow: callback => callback(0, 175) };
      if (type === 'ScrollView' && props?.horizontal && props.ref) props.ref.current = { scrollTo: ({ x }) => { filterOffset = x; } };
      if (type === 'FlatList' && props?.ref) props.ref.current = { scrollToOffset: value => scrollOffsets.push(value) };
      return { type, props: { ...props, children } };
    },
    useState(initial) { const i = cursor++; if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? initial() : initial }; return [slots[i].value, value => { const next = typeof value === 'function' ? value(slots[i].value) : value; if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; } }]; },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial }; },
    useMemo(fn, deps) { const i = cursor++; if (!slots[i] || !depsEqual(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value; },
    useCallback(fn, deps) { return React.useMemo(() => fn, deps); },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || !depsEqual(slots[i].deps, deps)) { slots[i]?.cleanup?.(); slots[i] = { deps }; pending.push(() => { slots[i].cleanup = fn(); }); } },
  };
  React.useLayoutEffect = React.useEffect;
  const navigation = { isFocused: () => true, addListener: (name, fn) => { listeners.set(name, fn); return () => listeners.delete(name); }, goBack() {} };
  const native = Object.fromEntries(['ActivityIndicator', 'FlatList', 'Modal', 'KeyboardAvoidingView', 'Pressable', 'ScrollView', 'Text', 'TextInput', 'TouchableOpacity', 'View'].map(name => [name, name]));
  native.Platform = { OS: platform }; native.StyleSheet = { create: x => x, hairlineWidth: 1 };
  native.AppState = { currentState: 'active', addEventListener: (_name, fn) => { appCallback = fn; return { remove() {} }; } };
  native.BackHandler = { addEventListener: () => ({ remove() {} }) };
  native.Keyboard = {
    dismiss() {},
    addListener: (name, callback) => { keyboardListeners.set(name, callback); return { remove: () => keyboardListeners.delete(name) }; },
  };
  native.PanResponder = { create: config => ({ panHandlers: config }) };
  native.Alert = { alert() {} }; native.Linking = { openURL: async url => { opened.push(url); } };
  const mocks = {
    "../components/market/PublicCatalogCount": "PublicCatalogCount",
    '../utils/navigationFeedCopy': navCopy,
    '../utils/additionalLocales.js': localeHelpers, '../../utils/additionalLocales.js': localeHelpers,
    react: React, 'react-native': native, 'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    'expo-network': { addNetworkStateListener: () => ({ remove() {} }) },
    '@expo/vector-icons/Feather': 'Feather', '@expo/vector-icons/FontAwesome5': 'FontAwesome5',
    '../theme/designV1': { useV1Colors: () => ({}) }, 'expo-clipboard': { setStringAsync: async value => { copied.push(value); } },
    '../components/externalFreight/ExternalFeedDatePicker': 'DatePicker', '../components/ui/v1/BookmarkButton': 'BookmarkButton',
    '../components/ui/v1/HeaderMenuButton': 'HeaderMenuButton',
    '../components/ui/v1/CountryFlag': { __esModule: true, default: 'CountryFlag', isKnownCountryFlag: code => ['CN', 'KZ'].includes(code) },
    '../components/ui/v1/PrimaryButton': 'PrimaryButton', '../components/ui/actions/SecondaryButton': 'SecondaryButton',
    '../components/externalFreight/CarrierDirectory': 'CarrierContactCard', '../components/externalFreight/ExternalFeedDescription': 'Description', '../components/ShareModal': 'ShareModal',
    '../config/env': env, '../utils/externalFreightShare': share, '../utils/externalFreightContact': contact, '../utils/externalFreightCardActions': cardActions,
    '../components/Toast': { useToast: () => ({ toast() {} }) }, '../utils/useI18n': { useI18n: () => ({ lang, sp: n => n, t: x => x }) },
    '../utils/ThemeContext': { useTheme: () => ({ theme: {} }) }, '../utils/AuthContext': { useAuth: () => ({ session: { user: { id: 'test-' + role, role } } }) },
    '../utils/listingAge': listingAge, '../utils/useListingClock': { useListingClock: () => Date.now() },
    '../utils/externalFreightSession': { sessionRole: () => role }, '../utils/truckConstants': { BODY_TYPES: [] },
    '../utils/countries': { ALL_COUNTRIES: [], getCountryName: x => x }, '../utils/externalFreightModel': model,
    '../utils/externalFeedKeyboardLayout': keyboardLayout,
    '../utils/externalFreightFeed': {
      externalFreightFeedCacheKey: (owner, filters, savedOnly) => JSON.stringify([owner, filters, savedOnly]),
      readExternalFreightFeedCache: async () => null,
      writeExternalFreightFeedCache: async () => {},
      externalFreightAPI: { event() {}, async list(query) {
      calls++;
      queries.push(query);
      if (query.include_counts && countPagePending) await countPagePending;
      if (suspended) await new Promise(resolve => { resolvePending = resolve; });
      if (fail) return { ok: false, error: 'network_error' };
      if (pageFor && !query.include_counts) return pageFor(query.cursor);
      return { ok: true, items: query.cursor ? fixtures.slice(30) : fixtures.slice(0, 30), next_cursor: query.cursor ? 'older-page' : 'page2', ...(listCounts && !query.cursor ? { counts: listCounts } : {}) };
    }, count: async () => countReply } },
  };
  const module = { exports: {} };
  vm.runInNewContext(code, { exports: module.exports, module, require: name => { assert.ok(name in mocks, name); return mocks[name]; }, AbortController, Map, Set, Date, console, setTimeout, clearTimeout,
    getComputedStyle: () => ({ overflowY: 'auto' }), requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
    setInterval: (fn, delay) => { intervals.set(fn, { delay, next: elapsed + delay }); return fn; }, clearInterval: fn => intervals.delete(fn) });
  function render() { cursor = 0; dirty = false; tree = module.exports.default({ navigation }); pending.splice(0).forEach(fn => fn()); }
  function nodes() { const all = []; function walk(n) { if (Array.isArray(n)) return n.forEach(walk); if (!n?.props || (n.type === 'Modal' && !n.props.visible)) return; all.push(n); walk(n.props.children); } walk(tree); return all; }
  return {
    async flush() { for (let i = 0; i < 12; i++) { if (dirty) render(); await tick(); } },
    list: () => nodes().find(n => n.type === 'FlatList'), warning: () => nodes().find(n => n.type === 'TouchableOpacity' && n.props.children.some(c => c?.type === 'Text' && c.props.children.some(s => typeof s === 'string' && s.includes('Нет соединения')))),
    focus: () => listeners.get('focus')?.(), blur: () => listeners.get('blur')?.(), app: state => { native.AppState.currentState = state; appCallback(state); },
    resume: () => { listeners.get('blur')?.(); listeners.get('focus')?.(); }, intervals: () => [...intervals.values()].map(timer => timer.delay),
    advance(ms) {
      const end = elapsed + ms;
      while (intervals.size) {
        const next = Math.min(...[...intervals.values()].map(timer => timer.next));
        if (next > end) break;
        elapsed = next;
        for (const [fn, timer] of intervals) if (timer.next === next) { timer.next += timer.delay; fn(); }
      }
      elapsed = end;
    },
    fail: value => { fail = value; }, setCountReply: value => { countReply = value; }, suspend: () => { suspended = true; }, release: () => { suspended = false; resolvePending?.(); }, calls: () => calls,
    node: id => nodes().find(n => n.props.testID === id), filterOffset: value => value === undefined ? filterOffset : (filterOffset = value), pressLabel: label => nodes().find(n => n.props.label === label).props.onPress(),
    keyboard: name => keyboardListeners.get(name)?.(),
    shareModal: () => nodes().find(n => n.type === 'ShareModal'),
    opened, copied, scrollOffsets, renderItem: item => nodes().find(n => n.type === 'FlatList').props.renderItem({ item }),
    queries, saved: () => nodes().find(n => n.props.testID === 'external-feed-saved-only').props.onPress(),
  };
}

test('внешние карточки сохраняют порядок флагов из API и не придумывают отсутствующие страны', async () => {
  const h = harness();
  await h.flush();
  const flags = item => {
    const card = h.renderItem({ id: 'route-test', status: 'active', contacts: [], body_types: [], ...item });
    const found = [];
    const walk = node => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node?.props) return;
      if (node.type === 'CountryFlag') found.push(node.props.code);
      walk(node.props.children);
    };
    walk(card);
    return found;
  };
  assert.deepEqual(flags({ origin: 'Китай', destination: 'Казахстан', origin_country: 'CN', destination_country: 'KZ' }), ['CN', 'KZ']);
  assert.deepEqual(flags({ origin: 'Казахстан', destination: 'Китай', origin_country: 'KZ', destination_country: 'CN' }), ['KZ', 'CN']);
  assert.deepEqual(flags({ origin: 'Китай', destination: 'Казахстан' }), []);
  assert.deepEqual(flags({ origin: 'Китай', destination: 'Казахстан', origin_country: 'XX', destination_country: 'KZ' }), ['KZ']);
  assert.deepEqual(flags({ origin: 'Китай', destination: 'Казахстан', origin_country: 'CN', destination_country: 'KZ', status: 'unavailable' }), []);
});

for (const delta of [-50, 50]) test(`web resume: смещение якоря ${delta}px компенсируется в обычной, не инвертированной ленте`, async () => {
  const h = harness({ platform: 'web' });
  await h.flush();
  h.list().props.onScrollBeginDrag();
  h.list().props.onScroll({ nativeEvent: { contentOffset: { y: 1200 }, contentSize: { height: 6000 }, layoutMeasurement: { height: 700 } } });
  h.list().props.onViewableItemsChanged({ viewableItems: [{ key: cards[10].id }] });
  let measurements = 0;
  const scroll = { scrollHeight: 6000, clientHeight: 700, scrollTop: 1200, parentElement: null };
  h.renderItem(cards[10]).props.ref({
    parentElement: scroll,
    getBoundingClientRect: () => ({ top: 180 + (measurements++ ? delta : 0) }),
  });
  h.resume(); await h.flush();
  assert.equal(scroll.scrollTop, 1200 + delta);
});

for (const role of ['driver', 'client']) for (const platform of ['android', 'ios', 'web']) test(`${role}/${platform}: лента не опрашивает сервер по таймеру, ручное обновление сразу`, async () => {
  const h = harness({ role, platform }); await h.flush();
  assert.deepEqual(h.intervals(), []);
  const initial = h.calls();
  h.advance(600000); await h.flush();
  assert.equal(h.calls(), initial, 'за 10 минут простоя нет повторных запросов');
  h.list().props.onRefresh(); await h.flush();
  assert.equal(h.calls(), initial + (role === 'client' ? 2 : 1));
});
test('скрытая лента не запрашивает сервер, возврат обновляет сразу', async () => {
  const h = harness(); await h.flush();
  for (const state of ['background', 'inactive']) {
    h.app(state); const before = h.calls();
    h.advance(120000); await h.flush(); assert.equal(h.calls(), before);
    h.app('active'); await h.flush(); assert.equal(h.calls(), before + 1);
  }
  h.blur(); const before = h.calls();
  h.advance(120000); await h.flush(); assert.equal(h.calls(), before);
  h.focus(); await h.flush(); assert.equal(h.calls(), before + 1);
});

for (const platform of ['android', 'ios', 'web']) test(`${platform}: новые объявления сверху в серверном порядке`, async () => {
  const h = harness({ platform }); await h.flush();
  assert.notEqual(h.list().props.inverted, true);
  assert.deepEqual(h.list().props.data.map(item => item.id), cards.slice(0, 30).map(item => item.id));
});

test('равные даты: фоновые первые30 сохраняют ранее загруженные60 и обновляют поля', () => {
  const result = model.mergeLiveFeed(cards, cards.slice(0, 30).map(x => ({ ...x, amount: 500 })), { hasMore: true });
  assert.deepEqual(result.map(x => x.id), cards.map(x => x.id));
  assert.equal(result[0].amount, 500);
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
for (const [sort, label] of [['price_asc', '↓ Дешевле'], ['price_desc', '↑ Дороже']]) {
  for (const mode of ['focus', 'AppState']) test(`${sort}: ${mode} обновляет все60, не обрезает хвост и продолжает cursor`, async () => {
    const fixtures = cards.map(item => ({ ...item, amount: Number(item.id), currency: 'USD', price_state: 'known' }));
    const h = harness({ fixtures }); await h.flush();
    h.node('external-feed-filter-price').props.onPress(); await h.flush();
    const choice = descendants(h.node('external-feed-price-options')).find(node =>
      node.type === 'TouchableOpacity' && descendants(node).some(child => child.type === 'Text' && child.props.children.includes(label)));
    choice.props.onPress(); await h.flush();
    h.node('external-feed-apply-filters').props.onPress(); await h.flush();
    assert.equal(h.queries.at(-1).sort, sort);
    h.list().props.onEndReached(); await h.flush();
    assert.equal(h.list().props.data.length, 60);
    // Цена изменила положение записи: нужно освежить весь загруженный префикс,
    // сохранив порядок сервера и следующий cursor, а не склеивать старые цены.
    fixtures.reverse(); fixtures[0] = { ...fixtures[0], amount: 500 };
    if (mode === 'focus') { h.blur(); h.focus(); }
    else { h.app('background'); h.app('active'); }
    await h.flush();
    assert.equal(h.list().props.data.length, 60);
    assert.equal(h.list().props.data[0].id, fixtures[0].id);
    assert.equal(h.list().props.data[0].amount, 500);
    assert.equal(new Set(h.list().props.data.map(item => item.id)).size, 60);
    h.list().props.onEndReached(); await h.flush();
    assert.equal(h.queries.at(-1).cursor, 'older-page');
  });
}
test('offline: предупреждение остаётся при повторном входе и исчезает только после успеха', async () => {
  const h = harness(); await h.flush(); h.fail(true); h.resume(); await h.flush();
  assert.ok(h.warning());
  h.suspend(); h.resume(); await h.flush(); assert.ok(h.warning(), 'warning не должен исчезать до ответа');
  h.release(); await h.flush(); assert.ok(h.warning());
  h.fail(false); h.resume(); await h.flush(); assert.equal(h.warning(), undefined); assert.equal(h.list().props.data.length, 30);
});
test('достижение конца во время фонового запроса не теряет следующую страницу', async () => {
  const h = harness(); await h.flush();
  h.suspend(); h.resume(); await h.flush();
  h.list().props.onEndReached(); await h.flush();
  assert.equal(h.list().props.data.length, 30);
  h.release(); await h.flush();
  assert.equal(h.list().props.data.length, 60);
  assert.equal(h.queries.at(-1).cursor, 'page2');
});

test('достижение конца кэшированной страницы сохраняет запрос до получения курсора', async () => {
  const h = harness();
  await h.flush();
  h.saved();
  await h.flush();

  h.suspend();
  h.saved();
  await h.flush();
  assert.equal(h.list().props.data.length, 30);
  h.list().props.onEndReached();
  h.release();
  await h.flush();

  assert.equal(h.queries.at(-1).cursor, 'page2');
  assert.equal(h.list().props.data.length, 60);
});

test('сброс кузова сохраняет откуда, а отдельный общий сброс очищает всё', async () => {
  const h = harness(); await h.flush();
  h.node('external-feed-filter-origin').props.onPress(); await h.flush();
  h.node('external-feed-location-search').props.onChangeText('Toshkent'); await h.flush();
  h.node('external-feed-apply-filters').props.onPress(); await h.flush();
  h.filterOffset(1000);
  h.node('external-feed-filter-body').props.onPress(); await h.flush();
  h.pressLabel('Сброс'); await h.flush();
  assert.equal(h.filterOffset(), 0, 'полоса не должна оставаться за пределами уменьшенного содержимого');
  assert.equal(h.queries.at(-1).origin, 'Toshkent');
  h.node('external-feed-filter-body').props.onPress(); await h.flush();
  h.node('external-feed-reset-all').props.onPress(); await h.flush();
  assert.equal(h.queries.at(-1).origin, undefined);
});

test('пустой фильтр закрывается крестиком/снаружи/найти и переключается без сброса', async () => {
  const h = harness(); await h.flush();
  for (const action of ['external-feed-filter-close', 'external-feed-filter-scrim', 'external-feed-apply-filters']) {
    h.node('external-feed-filter-origin').props.onPress(); await h.flush();
    h.node(action).props.onPress(); await h.flush();
    assert.equal(h.node('external-feed-filter-overlay'), undefined);
  }
  h.node('external-feed-filter-origin').props.onPress(); await h.flush();
  h.node('external-feed-location-search').props.onChangeText('Не применять'); await h.flush();
  h.node('external-feed-filter-destination').props.onPress(); await h.flush();
  assert.equal(h.node('external-feed-location-search').props.accessibilityLabel, 'Куда');
  assert.equal(h.node('external-feed-location-search').props.value, '');
  h.node('external-feed-filter-destination').props.onPress(); await h.flush();
  assert.equal(h.node('external-feed-filter-overlay'), undefined);
  h.node('external-feed-filter-origin').props.onPress(); await h.flush();
  assert.equal(h.node('external-feed-location-search').props.value, '');
});

function descendants(tree) {
  const all = [];
  function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node?.props) return;
    all.push(node); walk(node.props.children); walk(node.props.actions);
  }
  walk(tree); return all;
}
for (const role of ['driver', 'client']) test(`${role}: реальный env и helper открывают отправку даже без текста/телефона/цены`, async () => {
  const item = { id: 'minimal', kind: role === 'driver' ? 'cargo' : 'vehicle', status: 'active', contacts: [], body_types: [] };
  const h = harness({ role, fixtures: [item] }); await h.flush();
  const nodes = descendants(h.renderItem(item));
  const description = nodes.find(n => n.type === 'Description');
  const shareButton = nodes.find(n => n.props.testID === 'external-feed-share-minimal');
  const whatsappButton = nodes.find(n => n.props.testID === 'external-feed-whatsapp-minimal');
  assert.ok(shareButton);
  assert.ok(whatsappButton);
  assert.equal(whatsappButton.props.disabled, true);
  assert.ok(nodes.find(n => n.props.testID === 'external-feed-no-contact-minimal'));
  shareButton.props.onPress(); await h.flush();
  // Проверяем настоящее состояние экрана после нажатия, а не mock payload.
  const shareModal = h.shareModal();
  assert.equal(shareModal.props.url, 'https://apps.apple.com/kz/app/urtruck/id6764504167');
  assert.equal(shareModal.props.copyLinkText, 'https://play.google.com/store/apps/details?id=com.urtruck.app\nhttps://apps.apple.com/kz/app/urtruck/id6764504167');
  assert.match(shareModal.props.shareText, /Android: https:\/\/play\.google\.com/);
  assert.match(shareModal.props.shareText, /iPhone: https:\/\/apps\.apple\.com/);
  assert.ok(!shareModal.props.shareText.includes('https://urtruck.kz/'));
  assert.ok(shareModal.props.visible);
  shareModal.props.onClose(); await h.flush();
  assert.equal(h.shareModal(), undefined);
});

for (const role of ['driver', 'client']) test(`${role}: панель фильтров отделена от ленты, ввод и отмена сохраняют поведение`, async () => {
  const h = harness({ role }); await h.flush();
  h.node('external-feed-filter-origin').props.onPress(); await h.flush();
  const sheet = h.node('external-feed-filter-sheet');
  const overlay = h.node('external-feed-filter-overlay').props.style[0];
  assert.equal(overlay.position, 'absolute', 'RN 0.86 не экспортирует absoluteFillObject: геометрия должна быть задана явно');
  for (const edge of ['top', 'bottom', 'left', 'right']) assert.equal(overlay[edge], 0);
  assert.equal(h.node('external-feed-filter-scrim').props.style.position, 'absolute');
  assert.equal(h.node('external-feed-filter-keyboard-area').props.behavior, 'height', 'Android edge-to-edge не поднимает вложенное окно одним adjustResize');
  assert.equal(h.node('external-feed-filter-keyboard-area').props.keyboardVerticalOffset, h.node('external-feed-filter-overlay').props.style[1].top);
  assert.equal(sheet.props.accessibilityViewIsModal, true);
  assert.equal(sheet.props.style.borderWidth, 1);
  assert.ok(sheet.props.style.shadowOpacity > 0);
  assert.equal(sheet.props.style.elevation, 20);
  const input = h.node('external-feed-location-search');
  assert.equal(input.props.autoFocus, true);
  assert.equal(input.props.style.borderWidth, 2);
  input.props.onChangeText('Алматы'); await h.flush();
  assert.equal(h.node('external-feed-location-search').props.value, 'Алматы');
  h.pressLabel('Отмена'); await h.flush();
  assert.equal(h.node('external-feed-filter-sheet'), undefined);
});

test('iOS измеряет начало экрана и поднимает фильтр над клавиатурой', async () => {
  const h = harness({ platform: 'ios' }); await h.flush();
  h.node('external-freight-feed-screen').props.onLayout(); await h.flush();
  h.node('external-feed-filter-origin').props.onPress(); await h.flush();
  h.keyboard('keyboardWillShow'); await h.flush();
  const keyboard = h.node('external-feed-filter-keyboard-area');
  assert.equal(keyboard.props.behavior, 'padding');
  assert.equal(h.node('external-feed-filter-overlay').props.style[1].top, 0);
  assert.equal(keyboard.props.keyboardVerticalOffset, 175);
  h.keyboard('keyboardWillHide'); await h.flush();
  assert.equal(h.node('external-feed-filter-overlay').props.style[1].top, 110);
  assert.equal(h.node('external-feed-filter-keyboard-area').props.keyboardVerticalOffset, 285);
});
for (const role of ['driver', 'client']) test(`${role}: телефоны только копируются, звонилки нет`, async () => {
  const item = { id: 'phone', kind: role === 'driver' ? 'cargo' : 'vehicle', status: 'active',
    contacts: ['+7 (700) 000-00-01', '998500014250', '@source_user'], body_types: [] };
  const h = harness({ role, fixtures: [item] }); await h.flush();
  const nodes = descendants(h.renderItem(item));
  const primary = nodes.find(n => n.props.testID === 'external-feed-copy-phone-0');
  assert.ok(primary, 'основной телефон доступен в компактной карточке');
  await primary.props.onPress();
  const additional = nodes.find(n => n.props.testID === 'external-feed-additional-contacts-phone');
  assert.ok(additional, 'остальные контакты сохранены в раскрываемом описании');
  for (let index = 0; index < 2; index++) {
    const copy = descendants(additional).find(n => n.props.testID === `external-feed-copy-additional-phone-${index}`);
    assert.ok(copy, 'дополнительный контакт можно скопировать');
    await copy.props.onPress();
  }
  assert.deepEqual(h.copied, item.contacts);
  assert.deepEqual(h.opened, [], 'копирование не открывает внешние приложения');
  assert.ok(!nodes.some(n => n.props.testID?.startsWith('external-feed-call-')));
  assert.ok(!nodes.some(n => n.type === 'Feather' && n.props.name === 'phone'));
  await nodes.find(n => n.props.testID === 'external-feed-telegram-contact-phone-1').props.onPress();
  assert.deepEqual(h.opened, ['https://t.me/source_user']);
});
test('контакт перевозчика открывает тот же modal без фиктивного объявления', async () => {
  const item = { id: 'carrier', kind: 'carrier_contact', status: 'active', name: 'Синтетическая компания', phones: ['+77000000001'], sources: [] };
  const h = harness({ role: 'client', fixtures: [item] }); await h.flush();
  const card = h.renderItem(item);
  assert.equal(card.type, 'CarrierContactCard');
  card.props.onShare(); await h.flush();
  assert.match(h.shareModal().props.shareText, /Контакт перевозчика/);
  assert.ok(!h.shareModal().props.shareText.includes(item.phones[0]));
});

for (const role of ['driver', 'client']) test(`${role}: переход в свой пост и Share — независимые действия`, async () => {
  const item = { id: 'own', kind: role === 'driver' ? 'cargo' : 'vehicle', status: 'active', contacts: [],
    origin_source: 'UrTruck_obyavleniya', source_message_id: '44', body_types: [] };
  const h = harness({ role, fixtures: [item] }); await h.flush();
  let nodes = descendants(h.renderItem(item));
  const source = nodes.find(n => n.props.testID === 'external-feed-source-own');
  assert.ok(source);
  await source.props.onPress();
  assert.deepEqual(h.opened, ['https://t.me/UrTruck_obyavleniya/44']);
  const shareAction = nodes.find(n => n.props.testID === 'external-feed-share-own');
  shareAction.props.onPress(); await h.flush();
  assert.equal(h.shareModal().props.url, 'https://apps.apple.com/kz/app/urtruck/id6764504167');
  nodes = descendants(h.renderItem({ ...item, origin_source: 'foreign_chat' }));
  await nodes.find(n => n.props.testID === 'external-feed-source-own').props.onPress();
  assert.equal(h.opened.at(-1), 'https://t.me/foreign_chat/44');
  assert.ok(nodes.find(n => n.type === 'Description').props.actions);
});

for (const role of ['driver', 'client']) test(`${role}: компактные параметры, цена и телефон; исходник и дополнительные контакты сохранены`, async () => {
  const original = '🚚 Алматы → Москва\n' + 'Условия перевозки\n'.repeat(400) + '\nТелефон +998901234567\n  ';
  const item = { id: 'full', kind: role === 'driver' ? 'cargo' : 'vehicle', status: 'active',
    origin: 'Алматы', destination: 'Москва', amount: 7500, currency: 'USD', price_state: 'known',
    contacts: ['+77001234567'], source_contacts: ['+998901234567'], original_text: original, body_types: ['tent'] };
  const h = harness({ role, fixtures: [item] }); await h.flush();
  const nodes = descendants(h.renderItem(item));
  const position = id => nodes.findIndex(n => n.props.testID === id);
  const order = ['external-feed-summary-full', 'external-feed-price-full',
    'external-feed-copy-full-0', 'external-feed-additional-contacts-full'];
  for (const id of order) assert.ok(position(id) >= 0, `${id} должен присутствовать`);
  for (let i = 1; i < order.length; i++) assert.ok(position(order[i - 1]) < position(order[i]));
  assert.equal(nodes.find(n => n.type === 'Description').props.text, original);
  assert.equal(nodes.find(n => n.props.testID === 'external-feed-no-contact-full'), undefined);
  await nodes.find(n => n.props.testID === 'external-feed-copy-additional-full-0').props.onPress();
  assert.deepEqual(h.copied, ['+998901234567']);
});


for (const role of ['driver', 'client']) {
  test(role + ': короткие страницы повторяют неудачный B, но не зацикливают B → A', async () => {
    let interrupted = true;
    const h = harness({ role, pageFor(cursor) {
      if (!cursor) return { ok: true, items: cards.slice(0, 2), next_cursor: 'A' };
      if (cursor === 'A') return { ok: true, items: [cards[1]], next_cursor: 'B' };
      if (interrupted) return { ok: false, error: 'network_error' };
      return { ok: true, items: [cards[2]], next_cursor: 'A' };
    } });
    const cursors = () => h.queries.filter(q => !q.include_counts).map(q => q.cursor);
    await h.flush();
    assert.deepEqual(cursors(), [undefined, 'A', 'B']);
    assert.equal(h.list().props.data.length, 2);
    interrupted = false;
    h.warning().props.onPress();
    await h.flush();
    h.list().props.onEndReached();
    await h.flush();
    assert.deepEqual(cursors(), [undefined, 'A', 'B', 'B']);
    assert.deepEqual(Array.from(h.list().props.data, item => item.id), ['100', '99', '98']);
    h.list().props.onRefresh();
    await h.flush();
    assert.deepEqual(cursors().slice(4), [undefined, 'A', 'B']);
  });
}

test('автодогрузка ограничена даже при бесконечной выдаче разных курсоров с одним ID', async () => {
  let n = 0;
  const h = harness({ pageFor: () => ({ ok: true, items: [cards[0]], next_cursor: String(++n) }) });
  for (let i = 0; i < 5; i++) await h.flush();
  assert.equal(h.calls(), 31);
  assert.equal(h.list().props.data.length, 1);
  h.list().props.onEndReached();
  await h.flush();
  assert.equal(h.calls(), 32);
  assert.equal(h.queries.at(-1).cursor, '31');
});

test('ошибка следующей страницы сохраняет карточки и повторяет тот же cursor', async () => {
  const h = harness(); await h.flush();
  const original = h.list().props.data.map(item => item.id);
  h.fail(true); h.list().props.onEndReached(); await h.flush();
  assert.deepEqual(h.list().props.data.map(item => item.id), original);
  assert.ok(h.warning());
  h.fail(false); h.warning().props.onPress(); await h.flush();
  assert.equal(h.queries.at(-1).cursor, 'page2');
  assert.equal(h.list().props.data.length, 60);
  assert.equal(new Set(h.list().props.data.map(item => item.id)).size, 60);
});

for (const [lang, total, offers, carriers] of [
  ['RU', 'Внешние грузы', 'Внешние машины', 'Перевозчики и компании'],
  ['KK', 'Сыртқы жүктер', 'Сыртқы көліктер', 'Тасымалдаушылар мен компаниялар'],
  ['ZH', '外部货源', '外部车辆', '承运商和公司'],
  ['EN', 'External cargo', 'External vehicles', 'Carriers and companies'],
]) test(`${lang}: раздельный счётчик полной выдачи`, async () => {
  const h = harness({ role: 'client', lang, listCounts: { total: 1353, offers: 56, carriers: 1297 } });
  await h.flush();
  const text = h.node('external-feed-count-breakdown').props.children.join('');
  for (const value of [offers, carriers, '56', '1297']) assert.ok(text.includes(value));
  assert.ok(!text.includes('1353'));
  assert.equal(h.queries[0].include_counts, false);
  assert.equal(h.queries[1].include_counts, true);
  assert.equal(h.queries[1].limit, 1);
});
test('водитель: счётчик подтверждается API и пересчитывается для сохранённых', async () => {
  const h = harness({ countReply: { ok: true, kind: 'cargo', count: 60, offer_count: 60, carrier_count: 0 }, listCounts: { total: 3, offers: 3, carriers: 0 } });
  await h.flush();
  assert.equal(h.node('external-feed-cargo-count').props.children.join(''), 'Внешние грузы: 60');
  h.saved(); await h.flush();
  assert.equal(h.node('external-feed-cargo-count').props.children.join(''), 'Внешние грузы: 3');
  assert.equal(h.queries.at(-1).saved_only, true);
  assert.equal(h.queries.at(-1).include_counts, true);
});
test('водитель: счётчик запрашивается с выбранным фильтром', async () => {
  const h = harness({ listCounts: { total: 7, offers: 7, carriers: 0 } });
  await h.flush();
  h.node('external-feed-filter-origin').props.onPress(); await h.flush();
  h.node('external-feed-location-search').props.onChangeText('Алматы'); await h.flush();
  h.pressLabel('Найти'); await h.flush();
  assert.equal(h.queries.at(-1).origin, 'Алматы');
  assert.equal(h.queries.at(-1).include_counts, true);
  assert.equal(h.node('external-feed-cargo-count').props.children.join(''), 'Внешние грузы: 7');
});
test('водитель: карточки остаются видимыми при отсутствии counts в ответе фильтра', async () => {
  const h = harness({ listCounts: null });
  await h.flush();
  h.node('external-feed-filter-origin').props.onPress(); await h.flush();
  h.node('external-feed-location-search').props.onChangeText('China'); await h.flush();
  h.pressLabel('Найти'); await h.flush();
  assert.equal(h.queries.at(-1).include_counts, true);
  assert.equal(h.list().props.data.length, 30);
  assert.equal(h.node('external-feed-cargo-count').props.children.join(''), 'Внешние грузы: недоступно');
  assert.ok(h.node('external-feed-count-retry'));
  assert.match(h.node('external-feed-count-retry').props.children[0].props.children.join(''), /^Счётчик ленты временно недоступен\./);
});
test('водитель: ошибка счётчика не превращается в ноль и повтор восстанавливает значение', async () => {
  const h = harness({ countReply: { ok: false, error: 'network_error' } });
  await h.flush();
  assert.equal(h.node('external-feed-cargo-count').props.children.join(''), 'Внешние грузы: недоступно');
  assert.ok(h.node('external-feed-count-retry'));
  h.setCountReply({ ok: true, kind: 'cargo', count: 0, offer_count: 0, carrier_count: 0 });
  h.node('external-feed-count-retry').props.onPress(); await h.flush();
  assert.equal(h.node('external-feed-cargo-count').props.children.join(''), 'Внешние грузы: 0');
});
test('водитель: запоздалый ответ не заменяет счётчик сохранённых', async () => {
  let finish;
  const delayed = new Promise(resolve => { finish = resolve; });
  const h = harness({ countReply: delayed, listCounts: { total: 3, offers: 3, carriers: 0 } });
  await h.flush();
  h.saved(); await h.flush();
  assert.equal(h.node('external-feed-cargo-count').props.children.join(''), 'Внешние грузы: 3');
  finish({ ok: true, kind: 'cargo', count: 60, offer_count: 60, carrier_count: 0 });
  await h.flush();
  assert.equal(h.node('external-feed-cargo-count').props.children.join(''), 'Внешние грузы: 3');
});
test('общий счётчик берётся из отдельного endpoint без второго запроса ленты', async () => {
  const h = harness({ role: 'client', countReply: { ok: true, kind: 'vehicle', count: 1353, offer_count: 56, carrier_count: 1297 } });
  await h.flush();
  assert.ok(h.node('external-feed-count-breakdown').props.children.join('').includes('1297'));
  assert.equal(h.queries.length, 1);
});
test('некорректное расхождение категорий не отображается как достоверный счётчик', async () => {
  const h = harness({ role: 'client', listCounts: { total: 99, offers: 56, carriers: 1297 } });
  await h.flush();
  assert.equal(h.node('external-feed-count-breakdown').props.children.join(''), 'Внешние машины: недоступно · Перевозчики и компании: недоступно');
});

test('медленный счётчик старого API не задерживает полученные карточки', async () => {
  let finish;
  const reply = new Promise(resolve => { finish = resolve; });
  const h = harness({ role: 'client', countReply: reply });
  await h.flush();
  assert.equal(h.list().props.data.length, 30);
  assert.equal(h.node('external-feed-count-breakdown').props.children.join(''), 'Внешние машины: … · Перевозчики и компании: …');
  finish({ ok: true, kind: 'vehicle', count: 1353, offer_count: 56, carrier_count: 1297 });
  await h.flush();
  assert.ok(h.node('external-feed-count-breakdown').props.children.join('').includes('1297'));
});


test('медленный подсчёт по фильтру не задерживает первую страницу', async () => {
  let finish;
  const countPagePending = new Promise(resolve => { finish = resolve; });
  const h = harness({ role: 'client', countPagePending, listCounts: { total: 1353, offers: 56, carriers: 1297 } });
  await h.flush();
  assert.equal(h.list().props.data.length, 30);
  assert.equal(h.node('external-feed-count-breakdown').props.children.join(''), 'Внешние машины: … · Перевозчики и компании: …');
  finish(); await h.flush();
  assert.ok(h.node('external-feed-count-breakdown').props.children.join('').includes('1297'));
});
