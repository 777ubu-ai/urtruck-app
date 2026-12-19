import test from 'node:test';
import assert from 'node:assert/strict';
import Module, {createRequire} from 'node:module';
import path from 'node:path';

test('react-native-svg applies CSS selectors with the patched css-select', () => {
  const require = createRequire(import.meta.url);
  const svgRoot = path.dirname(require.resolve('react-native-svg/package.json'));
  // Load the SVG CSS implementation without loading the native React runtime.
  const load = Module._load;
  Module._load = function(request, ...args) {
    if (request === 'react-native-svg') {
      return {camelCase: phrase => phrase.replace(/[:-]([a-z])/g, (_, letter) => letter.toUpperCase())};
    }
    return load.call(this, request, ...args);
  };
  let inlineStyles;
  try {
    ({inlineStyles} = require(path.join(svgRoot, 'lib/commonjs/css/css.js')));
  } finally {
    Module._load = load;
  }
  const svg = {tag: 'svg', props: {}, children: [], parent: null};
  const style = {tag: 'style', props: {}, children: ['.red { fill: #ff0000; } rect { stroke: blue; }'], parent: svg};
  const rect = {tag: 'rect', props: {class: 'red'}, children: [], parent: svg};
  svg.children = [style, rect];
  assert.equal(inlineStyles(svg), svg);
  assert.equal(rect.style.fill, '#ff0000');
  assert.equal(rect.style.stroke, 'blue');
});
