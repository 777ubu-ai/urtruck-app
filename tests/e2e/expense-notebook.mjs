// Локально без портов. Реальные обработчики экранов, API и FastAPI, подменены
// навигация, нативные компоненты, разрешения, диск и тестовая аутентификация.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import test from 'node:test';
import vm from 'node:vm';
import { sessionRole } from '../../src/utils/publicationSession.js';
import { onboardingNavKey } from '../../src/utils/onboardingNavKey.js';
import * as model from '../../src/screens/notebook/model.js';
import * as expense from '../../src/utils/expenseModel.js';
import * as copy from '../../src/utils/expenseWorkspaceCopy.js';
import { LIGHT, DARK } from '../../src/theme/designV1Palette.js';

const require = createRequire(import.meta.url);
const babel = require('@babel/core');
function compile(file) {
  return babel.transformSync(readFileSync(file, 'utf8'), {
    babelrc: false,
    configFile: false,
    plugins: [require('@babel/plugin-transform-react-jsx'), require('@babel/plugin-transform-modules-commonjs')],
  }).code;
}
const app = compile('src/navigation/AppNavigator.js');
const screen = compile('src/screens/notebook/ExpenseNotebook.js');
const transport = compile('src/utils/expenseWorkspaceAPI.js');
const bridge = `
import os,sys,json,tempfile,io,base64
from PIL import Image
output=sys.stdout
sys.stdout=sys.stderr
from pathlib import Path
with tempfile.TemporaryDirectory(prefix="book-") as tmp:
    os.environ.update(DB_PATH=tmp+"/workspace.sqlite",URTRUCK_ENV="test",ENV="test")
    import pytest
    from tests.test_expense_workspace import client
    with pytest.MonkeyPatch.context() as mp:
        from database import db
        mp.setattr(db,"_maybe_expire_marketplace",lambda _: None)
        fixture=client.__wrapped__(Path(tmp),mp)
        api=next(fixture)
        from tests.test_expense_notebook import profiles, second_vehicle
        profiles()
        from tests.test_expense_workspace import post
        post(api, category="commission", finance_mode="forwarder")
        second_vehicle()
        post(api, amount="4.56", receipt=None)
        try:
            buf=io.BytesIO()
            Image.new("RGB",(3,3)).save(buf,format="JPEG")
            print(json.dumps(dict(data=base64.b64encode(buf.getvalue()).decode())),file=output,flush=True)
            for line in sys.stdin:
                path,method,body,user,role=json.loads(line)
                assert path.startswith("/expense-workspace/notebook")
                r=api.request(method,path.replace("/expense-workspace","/workspace",1),content=body,
                    headers={"Content-Type":"application/json","X-User":user,"X-Role":role})
                print(json.dumps([r.status_code,r.json()]),file=output,flush=True)
        finally:
            fixture.close()
`;
for (const os of ['ios', 'android', 'web'])
  test('Пять экранов с FastAPI и заглушками платформы ' + os, { timeout: 20000 }, async (t) => {
    const proc = spawn(process.env.PYTHON || 'python3', ['-c', bridge], {
      cwd: 'backend',
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    t.after(() => proc.stdin.end());
    const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
    const next = async () => JSON.parse((await lines.next()).value);
    const picture = await next();
    let user = { id: 'driver', role: 'driver' },
      online = true,
      clipboard = '',
      shared = '',
      saved = [],
      routes = [{ name: 'TripNotebookList' }];
    let context, slots, slot, dirty, nodes, callbacks, tick, onFocus;
    const memory = new Map(),
      states = new Map();
    const store = {
      get: async (k) => (k === 'ur_reg_token' ? 'token' : memory.get(k)),
      set: async (k, v) => memory.set(k, v),
      keys: async () => [...memory.keys()],
      remove: async (k) => memory.delete(k),
    };
    let dimensions = { width: 390, height: 844, fontScale: 1 };
    const navigation = {
      addListener: (event, fn) => {
        if (event === 'focus') onFocus = fn;
        return () => {};
      },
      navigate: (name, params) => routes.push({ name, params }),
      replace: (name, params) => routes.splice(-1, 1, { name, params }),
      goBack: () => routes.pop(),
      isFocused: () => true,
    };
    const react = {
      createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
      Fragment: 'Fragment',
      createContext: () => ({ Provider: 'Provider' }),
      useContext: () => context,
      useMemo(fn, deps) {
        const i = slot++;
        if (!slots[i] || !deps.every((d, j) => d === slots[i].deps[j])) slots[i] = { deps, value: fn() };
        return slots[i].value;
      },
      useCallback: (fn, deps) => react.useMemo(() => fn, deps),
      useState(initial) {
        const i = slot++,
          local = slots;
        if (!(i in local)) local[i] = typeof initial === 'function' ? initial() : initial;
        return [
          local[i],
          (v) => {
            local[i] = typeof v === 'function' ? v(local[i]) : v;
            dirty = true;
          },
        ];
      },
      useRef(initial) {
        return (slots[slot++] ??= { current: initial });
      },
      useEffect(fn, deps = []) {
        const i = slot++;
        if (!slots[i] || !deps.every((d, j) => d === slots[i][j])) {
          slots[i] = deps;
          callbacks.push(fn);
        }
      },
    };
    const native = Object.fromEntries(
      'Text View Image ActivityIndicator Pressable TextInput KeyboardAvoidingView ScrollView'
        .split(' ')
        .map((k) => [k, k]),
    );
    Object.assign(native, {
      Platform: { OS: os },
      Modal: 'Modal',
      Keyboard: { dismiss() {} },
      useWindowDimensions: () => dimensions,
      StyleSheet: { create: (s) => s, hairlineWidth: 1 },
      AppState: { addEventListener: () => ({ remove() {} }) },
    });
    const photo = async () => ({ assets: [{ uri: 'test', width: 100, height: 100 }] });
    const permissions = async () => ({ granted: true });
    const mocks = {
      react,
      'react-native': native,
      'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
      '@expo/vector-icons/Feather': 'Icon',
      '@react-navigation/native-stack': {
        createNativeStackNavigator: () => ({ Navigator: 'Stack', Screen: 'Screen' }),
      },
      'expo-clipboard': {
        setStringAsync: async (text) => {
          clipboard = text;
          return true;
        },
      },
      'expo-image-picker': {
        requestCameraPermissionsAsync: permissions,
        requestMediaLibraryPermissionsAsync: permissions,
        launchCameraAsync: photo,
        launchImageLibraryAsync: photo,
      },
      'expo-image-manipulator': {
        SaveFormat: { JPEG: 'jpg' },
        manipulateAsync: async () => ({ base64: picture.data }),
      },
      '../../utils/AuthContext': { useAuth: () => ({ session: { user } }) },
      '../../utils/useI18n': { useI18n: () => ({ lang: 'RU' }) },
      '../../theme/designV1': { useV1Colors: () => (os === 'android' ? DARK : LIGHT) },
      '../../theme/designV1Palette': { LIGHT },
      '../../components/Toast': { useToast: () => ({ toast() {} }) },
      '../../utils/expenseWorkspaceCopy': copy,
      '../../utils/expenseModel': expense,
      './model': model,
      '../../components/ui/AppConfirmModal': 'Confirm',
      '../../utils/storage': { storage: store, durableStorage: store },
      './storage': { storage: store },
      '../config/env': { API_BASE: '' },
      '../../config/env': { API_BASE: '' },
      './files': {
        shareText: async (text) => {
          shared = text;
        },
        saveFile: async (data, k) => saved.push(Buffer.from(data, 'base64').subarray(0, 2).toString()),
      },
      './authEvents': {
        authedFetch: async (path, { method, body }) => {
          if (!online) throw Error('offline');
          proc.stdin.write(JSON.stringify([path, method, body, user.id, user.role]) + '\n');
          const [status, data] = await next();
          return { status, ok: status === 200, json: async () => data };
        },
      },
    };
    function load(source) {
      const exports = {};
      vm.runInNewContext(source, {
        exports,
        require: (k) => {
          assert.ok(k in mocks, k);
          return mocks[k];
        },
        setInterval: (fn, delay) => {
          assert.equal(delay, 20000);
          tick = fn;
          return 1;
        },
        clearInterval() {},
        console,
      });
      return exports;
    }
    mocks['../../utils/expenseWorkspaceAPI'] = load(transport);
    const notebook = load(screen).default;
    // Выполняем настоящий AppNavigator и его компонент DriverExpenses.
    // Нативные примитивы и посторонние экраны здесь не монтируются.
    const workspace = 'ExpenseWorkspaceScreen';
    Object.assign(mocks, {
      '../utils/publicationSession': { sessionRole },
      '../utils/onboardingNavKey': { onboardingNavKey },
      '../utils/AuthContext': { useAuth: () => ({ session: { user }, hasToken: true, verificationLevel: 1 }) },
      '../utils/ThemeContext': { useTheme: () => ({ theme: LIGHT }) },
      '../utils/useI18n': mocks['../../utils/useI18n'],
      '../screens/notebook/ExpenseNotebook': notebook,
      '../screens/ExpenseWorkspaceScreen': workspace,
      '@react-navigation/bottom-tabs': { createBottomTabNavigator: () => ({}) },
      '../components/externalFreight/withExternalFeedFirstVisit': (v) => v,
    });
    for (const [, name] of app.matchAll(/require\("([^"]+)"\)/g)) mocks[name] ??= {};
    const navigator = load(app).default;
    function registered(name) {
      const screens = navigator().props.children.find((n) => n?.type === 'Fragment').props.children;
      const targets = screens.filter((n) => n?.props?.name === name);
      assert.equal(targets.length, 1, name);
      return targets[0].props.component;
    }
    function fromSource(file) {
      const source = readFileSync('src/screens/' + file + '.js', 'utf8');
      const callback = source.match(
        /(?:onPress|onExpenses)=\{(\(\) => navigation.navigate\('DriverExpenses', \{ role, targetId: session\?\.user\?\.id \}\))\}/,
      );
      assert.ok(callback, file);
      let entry;
      vm.runInNewContext(callback[1], {
        session: { user },
        role: user.role,
        navigation: {
          navigate: (name, params) => {
            entry = { name, params };
          },
        },
      })();
      return registered(entry.name)({ route: entry, navigation });
    }
    function checkRoutes() {
      assert.equal(fromSource('ProfileScreen').type, notebook);
      assert.equal(registered('AdvancedFinance'), workspace);
      if (user.role !== 'driver') return;
      assert.equal(fromSource('MyTripsScreen').type, notebook);
      const source = readFileSync('src/screens/DealWorkspaceScreenV2.js', 'utf8');
      const action = source.match(
        /onPress: (\(\) => \{ setAttachOpen\(false\); navigation.navigate\('DriverExpenses', \{ dealId \}\); \})/,
      );
      assert.ok(action);
      const previous = routes.at(-1);
      vm.runInNewContext(action[1], { navigation, dealId: 'd1', setAttachOpen() {} })();
      const route = routes.at(-1);
      const deal = registered(route.name)({ route, navigation });
      assert.equal(deal.type, workspace);
      assert.equal(deal.props.route.params.dealId, 'd1');
      navigation.goBack();
      assert.equal(routes.at(-1), previous);
    }
    checkRoutes();
    const root = () =>
      registered('DriverExpenses')({ route: { params: { role: user.role, targetId: user.id } }, navigation });
    function walk(n, path = '') {
      if (Array.isArray(n)) return n.forEach((x, i) => walk(x, path + i + '.'));
      if (!n?.props) return;
      const { type, props } = n;
      if (typeof type === 'function') {
        path += type.name + (props.key || '');
        if (!states.has(path)) states.set(path, []);
        slots = states.get(path);
        slot = 0;
        return walk(type(props), path);
      }
      if (type === 'Provider') context = props.value;
      if (type === 'Stack') {
        const route = routes.at(-1);
        if (!route) return;
        if (route.name === 'AdvancedFinance') {
          assert.equal(registered(route.name), workspace);
          return;
        }
        const component = props.children.find((x) => x.props.name === route.name).props.component;
        return walk({ type: component, props: { navigation, route } }, path);
      }
      nodes.push(n);
      walk(props.children, path);
      walk(props.footer, path + 'f');
    }
    async function render() {
      for (let i = 0; i < 500; i++) {
        dirty = false;
        nodes = [];
        callbacks = [];
        walk(root());
        callbacks.forEach((fn) => fn());
        if (!dirty && !context.busy) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw Error('Загрузка не закончилась');
    }
    const find = (k) => nodes.find((n) => n.props.testID === k || n.props.accessibilityLabel === k);
    const text = () =>
      nodes
        .filter((n) => n.type === 'Text')
        .flatMap((n) => n.props.children)
        .join(' ');
    async function click(k) {
      const n = typeof k === 'string' ? find(k) : k;
      assert.ok(n && !n.props.disabled, String(k) + ' ' + text());
      const old = routes.at(-1);
      await n.props.onPress();
      if (old !== routes.at(-1)) for (const key of states.keys()) if (key.includes('Screen')) states.delete(key);
      await render();
    }
    async function fill(k, v) {
      find(k).props.onChangeText(v);
      await render();
    }
    await render();
    assert.equal(nodes.filter((x) => x.props.testID === 'book-add-trip').length, 1);
    assert.ok(!find('workspace-mode-driver'));
    const linked = (vehicle) => context.state.trips.find((t) => t.context_id === 't1' && t.vehicle_id === vehicle);
    const openVehicle = (vehicle) => click('book-trip-' + linked(vehicle).id);
    assert.equal(context.state.trips.length, 3);
    assert.match(text(), /A123/);
    assert.match(text(), /C333/);
    assert.match(text(), /Машина не выбрана/);
    assert.equal(find('book-trip-trip:t2'), undefined);
    assert.doesNotMatch(text(), /Итого по всем машинам/);
    await openVehicle('v1');
    assert.match(text(), /Иу → Алматы/);
    assert.match(text(), /Комиссия/);
    if (context.hidden) await click('notebook-privacy');
    await click(nodes.find((n) => n.props.testID?.startsWith('book-entry-')));
    assert.equal(find('Изменить'), undefined);
    await click('book-entry-advanced');
    assert.equal(routes.at(-1).name, 'AdvancedFinance');
    assert.equal(routes.at(-1).params.expenseMode, 'forwarder');
    assert.equal(routes.at(-1).params.spentOn, '2026-12-19');
    navigation.goBack();
    await onFocus();
    await render();
    await click('book-record');
    await fill('book-amount', '0,02');
    await click('book-save');
    assert.match(text(), /12.32 ₸/);
    assert.equal(context.state.pending, 0);
    await click('Назад');
    await openVehicle('v3');
    await click('book-record');
    await fill('book-amount', '7,09');
    online = false;
    await click('book-save');
    assert.equal(linked('v3').entries[0].vehicle_id, 'v3');
    assert.equal(linked('v3').entries[0].pending, true);
    assert.match(text(), /7.09 ₸/);
    online = true;
    await click('Повторить');
    assert.equal(context.state.pending, 0);
    assert.equal(linked('v3').entries.length, 1);
    assert.equal(linked('v1').entries.length, 2);
    await click('Назад');
    await openVehicle(null);
    assert.equal(find('book-record'), undefined);
    assert.match(text(), /Машина не выбрана/);
    await click('book-export');
    await click('book-copy');
    assert.match(clipboard, /Машина не выбрана/);
    assert.match(clipboard, /4.56 KZT/);
    assert.doesNotMatch(clipboard, /12.32 KZT|7.09 KZT/);
    await click('Назад');
    await click('notebook-privacy');
    await click('Назад');
    await click('book-advanced');
    assert.equal(routes.at(-1).name, 'AdvancedFinance');
    navigation.goBack();
    await onFocus();
    await render();
    assert.ok(find('book-add-trip'));
    await click('book-add-trip');
    await fill('Название или госномер', 'КамАЗ');
    await click('book-create');
    assert.equal(routes.at(-1).name, 'TripLedger');
    await click('book-record');
    assert.ok(find('book-amount').props.autoFocus);
    assert.ok(find('book-fixed-form'));
    assert.ok(!nodes.some((n) => n.type === 'ScrollView'));
    assert.equal(nodes.filter((x) => x.props.testID === 'book-save').length, 1);
    await click('book-currency');
    assert.ok(nodes.some((x) => x.type === 'Modal'));
    assert.equal(nodes.filter((x) => x.props.testID?.startsWith('book-currency-')).length, 8);
    await click('book-currency-USD');
    assert.ok(!nodes.some((x) => x.type === 'Modal'));
    await click('book-currency');
    await click('book-currency-KZT');
    dimensions = { width: 320, height: 520, fontScale: 1.4 };
    await render();
    assert.ok(find('book-small-form'));
    dimensions = { width: 390, height: 844, fontScale: 1 };
    await render();
    find('book-form-content').props.onLayout({ nativeEvent: { layout: { height: 275 } } });
    find('book-fixed-form').props.onLayout({ nativeEvent: { layout: { height: 380 } } });
    await render();
    find('book-fixed-form').props.onLayout({ nativeEvent: { layout: { height: 210 } } });
    await render();
    assert.ok(find('book-small-form'));
    await fill('book-amount', '0,01');
    await click('Камера');
    await click('Убрать чек');
    await click('Галерея');
    await click('book-save');
    assert.doesNotMatch(text(), /0.01 ₸/);
    await click('notebook-privacy');
    assert.match(text(), /0.01 ₸/);
    await click('book-record');
    await fill('book-amount', '2');
    await click('book-border');
    online = false;
    await click('book-save');
    assert.match(text(), /Ожидает отправки/);
    online = true;
    await click('Повторить');
    assert.match(text(), /2.01 ₸/);
    await click('book-export');
    await click('book-copy');
    assert.match(clipboard, /2.01 KZT/);
    await click('book-share');
    assert.equal(shared, clipboard);
    await click('PDF');
    await click('Excel');
    assert.deepEqual(saved, ['%P', 'PK']);
    await click('notebook-privacy');
    assert.ok(find('book-copy').props.disabled);
    assert.doesNotMatch(text(), /2.01 ₸/);
    await click('Назад');
    await click('Назад');
    await click('notebook-privacy');
    assert.match(text(), /2.01 ₸/);
    await click(nodes.find((n) => n.props.testID?.startsWith('book-trip-')));
    const rows = () => nodes.filter((n) => n.props.testID?.startsWith('book-entry-'));
    const confirm = async () => {
      const modal = nodes.find((n) => n.type === 'Confirm' && n.props.visible);
      assert.ok(modal);
      await modal.props.onConfirm();
      await render();
    };
    await click(rows()[1]);
    await click('Посмотреть чек');
    assert.ok(nodes.find((n) => n.type === 'Image'));
    await click('Изменить');
    await fill('book-amount', '1,02');
    await click('book-save');
    await confirm();
    assert.match(text(), /3.02 ₸/);
    await click(rows()[0]);
    await click('Удалить');
    await confirm();
    assert.match(text(), /1.02 ₸/);
    await click('Архив');
    assert.equal(find('book-record'), undefined);
    await click('Вернуть из архива');
    assert.ok(find('book-record'));
    await click('Назад');
    user = { id: 'driver', role: 'client' };
    await render();
    assert.doesNotMatch(text(), /КамАЗ/);
    checkRoutes();
    async function switchProfile(id, role) {
      user = { id, role };
      states.clear();
      routes = [{ name: 'TripNotebookList' }];
      await render();
    }
    await switchProfile('boss', 'client');
    await click('book-advanced');
    navigation.goBack();
    await onFocus();
    await render();
    assert.ok(find('book-fleet'));
    await click('book-fleet');
    await click('fleet-start');
    await fill('fleet-target', 'driver');
    await click('fleet-invite');
    await click('fleet-copy-code');
    assert.ok(clipboard.length >= 40);
    await switchProfile('driver', 'driver');
    await click('book-fleet');
    assert.equal(find('fleet-start'), undefined);
    await fill('fleet-code', clipboard);
    await click('fleet-accept');
    assert.match(text(), /boss/);
    await click('Назад');
    assert.equal(routes.at(-1).name, 'TripNotebookList');
    await switchProfile('boss', 'client');
    await click('book-add-trip');
    await fill('Название или госномер', 'ABC-33');
    await click('Иван');
    await click('book-create');
    await click('Назад');
    assert.match(text(), /Итого по всем машинам/);
    assert.equal(nodes.filter((n) => n.props.accessibilityLabel === 'Поделиться отчётом').length, 1);
    await switchProfile('driver', 'driver');
    assert.match(text(), /ABC-33/);
    assert.equal(find('Поделиться отчётом'), undefined);
    // Сохраняем открытый экземпляр книжки водителя до отзыва с другого устройства.
    const openDriver = { states: new Map(states), routes, user, refresh: tick };
    await switchProfile('boss', 'client');
    await click('book-fleet');
    await click('fleet-revoke-driver');
    await confirm();
    states.clear();
    for (const [k, v] of openDriver.states) states.set(k, v);
    user = openDriver.user;
    routes = openDriver.routes;
    await openDriver.refresh();
    await render();
    assert.doesNotMatch(text(), /ABC-33/);
    assert.match(text(), /КамАЗ/);
    await click('Назад');
    assert.equal(routes.length, 0);
  });
