import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withAdditionalLanguageTree } from '../../src/utils/additionalLocales.js';

test('profile switch and registration prompts are localized in five additional languages', () => {
  const profileSource = readFileSync('src/screens/ProfileScreen.js', 'utf8');
  assert.match(profileSource, /testID="profile-switch-action"/);
  const ru = {switch:'Сменить профиль',createTitle:'Создать второй профиль',confirmSwitch:'Переключиться на другой профиль?',name:'Имя профиля',code:'Код подтверждения',sendCode:'Отправить код',create:'Создать и переключить',cancel:'Отмена',codeSent:'Код отправлен на подтверждённый способ входа.',codeLabel:'Код',genericError:'Не удалось выполнить действие. Проверьте соединение и повторите попытку.',nameRequired:'Введите имя длиной не менее двух символов.'};
  for (const phrase of Object.values(ru)) assert.ok(profileSource.includes(phrase), phrase);
  const copy = withAdditionalLanguageTree({ RU: ru, EN: ru });
  const switches = { TR: 'Profili değiştir', UZ: 'Profilni almashtirish', KY: 'Профилди алмаштыруу', TG: 'Иваз кардани профил', BE: 'Змяніць профіль' };
  for (const [lang, label] of Object.entries(switches)) {
    assert.equal(copy[lang].switch, label, lang);
    for (const [key, original] of Object.entries(ru)) {
      assert.ok(copy[lang][key], `${lang}.${key}`);
      if (key !== 'codeLabel') assert.notEqual(copy[lang][key], original, `${lang}.${key}`);
    }
  }
});
