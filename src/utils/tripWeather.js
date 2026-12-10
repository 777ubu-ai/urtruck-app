// При отсутствии данных не превращаем null или пустую строку в нулевую температуру.
export function readCurrentWeather(payload) {
  const temperature = payload?.current?.temperature_2m;
  const code = payload?.current?.weather_code;
  if (typeof temperature !== 'number' || !Number.isFinite(temperature)
    || typeof code !== 'number' || !Number.isFinite(code)) return null;
  return { temperature, code };
}
