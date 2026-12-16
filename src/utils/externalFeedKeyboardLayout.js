// На iOS экран ленты может начинаться ниже верхнего баннера.
// Для клавиатуры нужна координата окна, а панели требуется место над фильтрами.
export function getExternalFeedKeyboardLayout(platform, filterBottom, screenTop, keyboardVisible) {
  if (platform === 'ios') {
    const top = keyboardVisible ? 0 : filterBottom;
    return { overlayTop: top, keyboardVerticalOffset: Math.max(0, screenTop || 0) + top };
  }
  return { overlayTop: filterBottom, keyboardVerticalOffset: filterBottom };
}
