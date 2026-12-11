// Регрессия P0-hotfix TestFlight 1.0.7 build18 (28.08.2026), §6.
//
// Баг: «Нижняя строка ввода сообщения в чате иногда пропадает». Root cause:
// FlatList сообщений сворачивал composer до тонкой ручки-хэндла на обычный
// скролл истории. Для build 18 правило стало проще и надёжнее: composer
// вообще не имеет collapsed-режима и всегда остаётся видимым.
//
// Run: node --experimental-loader ./tests/frontend/loader.mjs --test \
//        tests/frontend/test_deal_chat_composer_visibility.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createVoiceTranscriptState } from '../../src/utils/voiceTranscriptState.js';

const src = readFileSync('src/screens/DealWorkspaceScreenV2.js', 'utf8');

test('composer: collapsed-режим полностью убран из чата сделки', () => {
  assert.doesNotMatch(src, /composerCollapsed/);
  assert.doesNotMatch(src, /setComposerCollapsed/);
  assert.doesNotMatch(src, /deal-chat-composer-collapsed/);
  assert.doesNotMatch(src, /composerCollapsedHandle/);
  assert.doesNotMatch(src, /onScrollBeginDrag=\{collapseComposer\}/);
  assert.match(src, /testID="deal-chat-composer"/);
  assert.match(src, /testID="deal-chat-input"/);
});

test('Android chat dock uses the shared measured IME overlap only when resize is bypassed', () => {
  assert.match(src, /useKeyboardDockInset/);
  assert.match(src, /const keyboardDockInset = useKeyboardDockInset\(window\.height\)/);
  assert.doesNotMatch(src, /useKeyboardDockInset\(window\.height, insets\.top\)/,
    'the top safe-area must not be applied a second time to the IME dock');
  assert.match(src, /style=\{\[s\.chatFullscreen, \{ paddingBottom: keyboardDockInset \}\]\}/);
  const dock = src.slice(src.indexOf('s.composerDock,'), src.indexOf('testID="deal-chat-composer-dock"'));
  assert.doesNotMatch(dock, /position: 'absolute'|bottom: keyboardDockInset/,
    'composer должен занимать место в том же viewport, что и список сообщений');
  assert.doesNotMatch(src, /paddingBottom: COMPOSER_INPUT_MAX_HEIGHT \+ 52/);
  assert.match(src, /Platform\.OS === 'ios' \? 'padding' : undefined/);
  assert.match(src, /keyboardDidShow/);
  assert.match(src, /keyboardDidHide/);
  assert.match(src, /testID="deal-chat-composer-dock"/);
  assert.match(src, /<VoiceMessageBubble[\s\S]*t=\{t\}/);
  const bubble = readFileSync('src/components/VoiceMessageBubble.js', 'utf8');
  assert.match(bubble, /testID="voice-transcription-loading"/);
  assert.match(bubble, /testID="voice-transcription-error"/);
  assert.match(bubble, /t\('voice_to_text'\)/);
  assert.match(bubble, /testID="voice-original-btn"/);
  assert.match(bubble, /const primaryTranscript = hasTranslation/);
  assert.doesNotMatch(bubble, /voice-translation-btn/);
});

test('ошибка распознавания остаётся локализованной после выделения состояния голоса', async () => {
  assert.match(src, /voiceText\.view\(item\.id, lang, t\)/);
  const state = createVoiceTranscriptState({
    transcribe: async () => { throw new Error('private provider response'); },
    translate: async () => assert.fail('после ошибки STT перевод не вызывается'),
  });
  await state.toggle({ id: 'voice-error' }, 'RU');
  const calls = [];
  const view = state.view('voice-error', 'RU', (key) => { calls.push(key); return 'Не удалось распознать'; });
  assert.deepEqual(calls, ['voice_transcription_unavailable']);
  assert.equal(view.errorText, 'Не удалось распознать');
  assert.equal(view.transcribing, false);
});

test('composer switches controls by input state and protects rapid send', () => {
  assert.match(src, /const hasComposerText = input\.length > 0/);
  assert.match(src, /\{!hasComposerText \? \(/);
  assert.match(src, /\{hasComposerText \? \(/);
  assert.match(src, /textSendBusyRef\.current/);
  assert.match(src, /blurOnSubmit=\{false\}/);
  assert.match(src, /returnKeyType="default"/);
  assert.match(src, /COMPOSER_INPUT_MAX_HEIGHT = 88/);
});

test('emoji control is a visible sibling of the multiline native input', () => {
  assert.match(src, /inputShell: \{[^\n]*flexDirection: 'row', alignItems: 'flex-end'/,
    'the input and emoji must use a shared row, never overlapping native layers');
  assert.match(src, /input: \{[^\n]*flex: 1[^\n]*paddingRight: 8/,
    'the native input must occupy only its own flex slot');
  assert.match(src, /inputEmojiButton: \{[^\n]*flexShrink: 0[^\n]*width: 40, height: 40/,
    'the emoji must retain an independent, visible 40dp control at multiline height');
  assert.doesNotMatch(src, /inputEmojiButton: \{[^\n]*position: 'absolute'/,
    'an absolute emoji control can be painted below Android multiline TextInput');
});

test('изменение viewport прокручивает к последнему, но не отрывает чтение истории', () => {
  const body = src.split('scheduleAutoScrollRef.current = () => {')[1].split('\n  };')[0];
  let calls = 0;
  const timers = [];
  const mounted = { current: true };
  const userScrolledAwayRef = { current: false };
  const nearBottomRef = { current: true };
  const run = new Function('mounted', 'userScrolledAwayRef', 'nearBottomRef', 'listRef', 'setTimeout', body)
    .bind(null, mounted, userScrolledAwayRef, nearBottomRef,
      { current: { scrollToEnd: () => calls++ } }, (fn) => timers.push(fn));
  run();
  assert.equal(calls, 1);
  userScrolledAwayRef.current = true;
  nearBottomRef.current = false;
  for (const timer of timers.splice(0)) timer();
  assert.equal(calls, 1, 'поздние layout callbacks не сдвигают открытую историю');
  run();
  assert.equal(calls, 1);
  userScrolledAwayRef.current = false;
  nearBottomRef.current = true;
  mounted.current = false;
  for (const timer of timers) timer();
  assert.equal(calls, 1, 'после ухода с экрана callbacks не прокручивают список');
});


test('история старой сделки запрашивает принадлежащую участнику комнату и позволяет повторить запрос', () => {
  const refresh = src.slice(src.indexOf('const refreshDeal ='), src.indexOf('const refreshTimeline ='));
  assert.match(refresh, /marketAPI\.getDeal\(dealId\)/);
  assert.match(refresh, /if \(!roomId && !server\.chat_room_id\) \{[\s\S]*chatAPI\.rooms\(\)[\s\S]*item\.deal_id === dealId/);
  assert.match(refresh, /else setRoomUnavailable\(true\)/);
  assert.match(src, /onPress=\{roomId \? loadMessages : refreshDeal\}/);
});
