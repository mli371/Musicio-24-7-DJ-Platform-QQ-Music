const OPEN_METEO_FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const DEFAULT_CITY = 'San Francisco';
const DEFAULT_LAT = 37.7749;
const DEFAULT_LON = -122.4194;
const DEFAULT_TIMEZONE = 'America/Los_Angeles';
const CACHE_TTL_MS = readIntEnv('WEATHER_CACHE_TTL_MS', 30 * 60 * 1000);

let cache = null;

export function getWeatherStatus() {
  const provider = process.env.WEATHER_PROVIDER || 'open_meteo';
  const configured = provider === 'open_meteo'
    && Number.isFinite(readNumberEnv('WEATHER_LAT', DEFAULT_LAT))
    && Number.isFinite(readNumberEnv('WEATHER_LON', DEFAULT_LON));

  return {
    provider,
    ok: provider === 'open_meteo' && configured,
    configured,
    city: process.env.WEATHER_CITY || DEFAULT_CITY,
    timezone: getWeatherTimezone(),
    cached: Boolean(cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS),
    lastFetchedAt: cache?.fetchedAt ? new Date(cache.fetchedAt).toISOString() : null,
    message: provider === 'open_meteo'
      ? 'Open-Meteo weather provider is configured. No API key required.'
      : `Unknown WEATHER_PROVIDER "${provider}". Supported: open_meteo.`,
  };
}

export async function getCurrentWeather(options = {}) {
  const provider = process.env.WEATHER_PROVIDER || 'open_meteo';
  if (provider !== 'open_meteo') throw new Error(`Unknown WEATHER_PROVIDER "${provider}"`);

  const now = Date.now();
  if (!options.forceRefresh && cache && now - cache.fetchedAt < CACHE_TTL_MS) {
    return { ...cache.data, cached: true };
  }

  try {
    const data = await fetchOpenMeteoWeather();
    cache = { fetchedAt: Date.now(), data };
    return { ...data, cached: false };
  } catch (e) {
    if (options.allowStale && cache?.data) return { ...cache.data, cached: true, stale: true, error: e.message };
    throw e;
  }
}

async function fetchOpenMeteoWeather() {
  const lat = readNumberEnv('WEATHER_LAT', DEFAULT_LAT);
  const lon = readNumberEnv('WEATHER_LON', DEFAULT_LON);
  const timezone = getWeatherTimezone();
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    timezone,
    forecast_days: '1',
    current: [
      'temperature_2m',
      'relative_humidity_2m',
      'apparent_temperature',
      'precipitation',
      'weather_code',
      'wind_speed_10m',
    ].join(','),
    hourly: 'precipitation_probability',
  });

  const res = await fetch(`${OPEN_METEO_FORECAST_URL}?${params.toString()}`, {
    headers: { 'user-agent': 'Musicio/0.1 weather context' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);

  const json = await res.json();
  const current = json.current ?? {};
  const code = Number(current.weather_code ?? NaN);
  const tempC = Number(current.temperature_2m);
  const feelsC = Number(current.apparent_temperature);
  const weather = weatherCodeText(code);

  return {
    provider: 'open_meteo',
    city: process.env.WEATHER_CITY || DEFAULT_CITY,
    latitude: lat,
    longitude: lon,
    timezone,
    time: current.time ?? null,
    code,
    text: weather.zh,
    textEn: weather.en,
    tempC: roundOne(tempC),
    tempF: roundOne(cToF(tempC)),
    apparentC: roundOne(feelsC),
    apparentF: roundOne(cToF(feelsC)),
    humidity: numberOrNull(current.relative_humidity_2m),
    precipitationMm: numberOrNull(current.precipitation),
    windKmh: numberOrNull(current.wind_speed_10m),
    rainChance: nearestHourlyValue(json.hourly?.time, json.hourly?.precipitation_probability, current.time),
    fetchedAt: new Date().toISOString(),
  };
}

function getWeatherTimezone() {
  return process.env.WEATHER_TIMEZONE
    || process.env.SCHEDULER_TIMEZONE
    || process.env.LOCAL_TIMEZONE
    || DEFAULT_TIMEZONE;
}

function weatherCodeText(code) {
  if (code === 0) return { zh: '晴朗', en: 'Clear sky' };
  if ([1, 2].includes(code)) return { zh: '少云', en: 'Mainly clear' };
  if (code === 3) return { zh: '多云', en: 'Overcast' };
  if ([45, 48].includes(code)) return { zh: '有雾', en: 'Fog' };
  if ([51, 53, 55].includes(code)) return { zh: '毛毛雨', en: 'Drizzle' };
  if ([56, 57].includes(code)) return { zh: '冻毛毛雨', en: 'Freezing drizzle' };
  if ([61, 63, 65].includes(code)) return { zh: '下雨', en: 'Rain' };
  if ([66, 67].includes(code)) return { zh: '冻雨', en: 'Freezing rain' };
  if ([71, 73, 75, 77].includes(code)) return { zh: '下雪', en: 'Snow' };
  if ([80, 81, 82].includes(code)) return { zh: '阵雨', en: 'Rain showers' };
  if ([85, 86].includes(code)) return { zh: '阵雪', en: 'Snow showers' };
  if ([95, 96, 99].includes(code)) return { zh: '雷暴', en: 'Thunderstorm' };
  return { zh: '天气未知', en: 'Unknown' };
}

function nearestHourlyValue(times = [], values = [], currentTime = '') {
  if (!Array.isArray(times) || !Array.isArray(values) || !times.length) return null;
  const index = times.findIndex(time => time === currentTime?.slice(0, 13) + ':00');
  const fallback = times.findIndex(time => time >= currentTime);
  const resolvedIndex = index >= 0 ? index : fallback >= 0 ? fallback : values.length - 1;
  const value = values[resolvedIndex];
  return numberOrNull(value);
}

function readNumberEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}

function readIntEnv(name, fallback) {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.floor(value);
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function cToF(celsius) {
  return Number.isFinite(celsius) ? (celsius * 9) / 5 + 32 : null;
}

function roundOne(value) {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}
