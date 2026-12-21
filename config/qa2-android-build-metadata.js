/**
 * Версия и последовательность отдельного Android QA2-пакета.
 * Версия приложения берётся из app.json, код QA2 растёт независимо от production.
 */
const { version } = require('../app.json').expo;
const QA2_ANDROID_VERSION_NAME = `${version}-qa2`;
const QA2_ANDROID_PREVIOUS_VERSION_CODE = 214494494;
const QA2_ANDROID_VERSION_CODE = QA2_ANDROID_PREVIOUS_VERSION_CODE + 1;

if (!/^\d+\.\d+\.\d+$/.test(version)
  || !Number.isSafeInteger(QA2_ANDROID_VERSION_CODE)
  || QA2_ANDROID_VERSION_CODE <= QA2_ANDROID_PREVIOUS_VERSION_CODE
  || QA2_ANDROID_VERSION_CODE > 2100000000) {
  throw new Error('Некорректная версия или versionCode Android QA2');
}

module.exports = {
  QA2_ANDROID_VERSION_NAME,
  QA2_ANDROID_PREVIOUS_VERSION_CODE,
  QA2_ANDROID_VERSION_CODE,
};
