import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const babel = require('@babel/core');
const { parse } = require('@babel/parser');
const source = readFileSync('App.js', 'utf8');
const root = parse(source, { sourceType: 'module', plugins: ['jsx'] })
  .program.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'App');
const code = babel.transformSync(source.slice(root.start, root.end), {
  babelrc: false,
  configFile: false,
  plugins: [require('@babel/plugin-transform-react-jsx')],
}).code;

function renderRoot(os) {
  let hides = 0;
  const scope = {
    Platform: { OS: os },
    SplashScreen: { hide: () => { hides += 1; } },
    useRef: current => ({ current }),
    useCallback: callback => callback,
    useEffect: () => {},
    React: { createElement: (type, props, ...children) => ({ type, props, children }) },
    View: 'view',
    AndroidBrandedLaunchSplash: 'android-splash',
    ErrorBoundary: 'boundary',
    ThemeProvider: 'theme',
    AuthProvider: 'auth',
    AppInner: 'inner',
  };
  const element = vm.runInNewContext(code + '\nApp();', scope);
  return { element, hides: () => hides };
}

test('iOS скрывает нативную заставку после первого layout корня', () => {
  const { element, hides } = renderRoot('ios');
  assert.equal(element.type, 'view');
  assert.equal(hides(), 0);
  element.props.onLayout();
  element.props.onLayout();
  assert.equal(hides(), 1);
  assert.equal(element.children[0].type, 'android-splash');
});

test('Android и web сохраняют собственный запуск без вызова iOS API', () => {
  for (const os of ['android', 'web']) {
    const { element, hides } = renderRoot(os);
    assert.equal(element.type, 'android-splash');
    assert.equal(hides(), 0);
  }
});
