import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DEFAULT_TIMEZONE = 'America/Los_Angeles';
const DEFAULT_LOOKAHEAD_HOURS = 24;
const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

let cache = null;

export function getCalendarStatus() {
  const provider = getCalendarProvider();
  const source = getCalendarSource();
  const configured = provider === 'ics' && Boolean(source.url || source.file);
  const supported = provider === 'none' || provider === 'ics';
  const ttl = getCalendarCacheTtlMs();

  return {
    provider,
    ok: provider === 'ics' && configured,
    configured,
    source: source.url ? 'url' : source.file ? 'file' : null,
    timezone: getCalendarTimezone(),
    cached: Boolean(cache && Date.now() - cache.fetchedAt < ttl),
    lastFetchedAt: cache?.fetchedAt ? new Date(cache.fetchedAt).toISOString() : null,
    message: getCalendarStatusMessage({ provider, configured, supported, source }),
  };
}

export async function getUpcomingEvents(options = {}) {
  const provider = getCalendarProvider();
  if (provider === 'none') return [];
  if (provider !== 'ics') throw new Error(`Unknown CALENDAR_PROVIDER "${provider}"`);

  const source = getCalendarSource();
  if (!source.url && !source.file) return [];

  const ttl = getCalendarCacheTtlMs();
  const sourceKey = source.url || source.file;
  const now = new Date();
  const fresh = cache
    && cache.sourceKey === sourceKey
    && Date.now() - cache.fetchedAt < ttl;

  let raw = fresh && !options.forceRefresh ? cache.raw : null;
  if (!raw) {
    try {
      raw = await loadIcsSource(source);
      cache = { fetchedAt: Date.now(), sourceKey, raw };
    } catch (e) {
      if (options.allowStale && cache?.raw && cache.sourceKey === sourceKey) raw = cache.raw;
      else throw e;
    }
  }

  return parseIcsCalendar(raw, {
    now,
    hours: readPositiveNumber(options.hours, readIntEnv('CALENDAR_LOOKAHEAD_HOURS', DEFAULT_LOOKAHEAD_HOURS)),
    limit: readPositiveNumber(options.limit, 20),
    timezone: getCalendarTimezone(),
  });
}

export function parseIcsCalendar(raw, options = {}) {
  if (!raw || typeof raw !== 'string') return [];

  const timezone = options.timezone || getCalendarTimezone();
  const now = options.now instanceof Date ? options.now : new Date(options.now ?? Date.now());
  const hours = readPositiveNumber(options.hours, DEFAULT_LOOKAHEAD_HOURS);
  const limit = Math.max(1, Math.floor(readPositiveNumber(options.limit, 20)));
  const windowEnd = new Date(now.getTime() + hours * 60 * 60 * 1000);

  const events = [];
  for (const block of extractEventBlocks(raw)) {
    const event = parseEventBlock(block, timezone);
    if (!event) continue;

    const occurrences = event.rrule
      ? expandRecurringEvent(event, now, windowEnd, timezone)
      : [event];

    occurrences
      .filter(item => eventIntersectsWindow(item, now, windowEnd))
      .forEach(item => events.push(item));
  }

  return events
    .sort((a, b) => a.startDate - b.startDate)
    .slice(0, limit)
    .map(event => toPublicEvent(event, timezone, now));
}

function getCalendarProvider() {
  return (process.env.CALENDAR_PROVIDER || 'none').trim().toLowerCase();
}

function getCalendarSource() {
  return {
    url: trimEnv('CALENDAR_ICS_URL'),
    file: trimEnv('CALENDAR_ICS_FILE'),
  };
}

function getCalendarStatusMessage({ provider, configured, supported, source }) {
  if (!supported) return `Unknown CALENDAR_PROVIDER "${provider}". Supported: none, ics.`;
  if (provider === 'none') return 'Calendar hook is disabled. Set CALENDAR_PROVIDER=ics to enable.';
  if (!configured) return 'Set CALENDAR_ICS_URL or CALENDAR_ICS_FILE to enable calendar context.';
  return `ICS calendar configured from ${source.url ? 'URL' : 'file'}.`;
}

function getCalendarTimezone() {
  return process.env.CALENDAR_TIMEZONE
    || process.env.SCHEDULER_TIMEZONE
    || process.env.LOCAL_TIMEZONE
    || DEFAULT_TIMEZONE;
}

function getCalendarCacheTtlMs() {
  return readIntEnv('CALENDAR_CACHE_TTL_MS', DEFAULT_CACHE_TTL_MS);
}

async function loadIcsSource(source) {
  if (source.url) {
    const res = await fetch(source.url, {
      headers: { 'user-agent': 'Musicio/0.1 calendar context' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Calendar ICS HTTP ${res.status}`);
    return res.text();
  }

  const filePath = path.isAbsolute(source.file) ? source.file : path.join(ROOT, source.file);
  return fs.readFile(filePath, 'utf-8');
}

function extractEventBlocks(raw) {
  const lines = unfoldIcsLines(raw);
  const blocks = [];
  let current = null;

  for (const line of lines) {
    const upper = line.trim().toUpperCase();
    if (upper === 'BEGIN:VEVENT') {
      current = [];
      continue;
    }
    if (upper === 'END:VEVENT') {
      if (current) blocks.push(current);
      current = null;
      continue;
    }
    if (current) current.push(line);
  }

  return blocks;
}

function unfoldIcsLines(raw) {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')
    .map(line => line.trimEnd())
    .filter(Boolean);
}

function parseEventBlock(lines, timezone) {
  const props = new Map();
  for (const line of lines) {
    const prop = parseIcsProperty(line);
    if (!prop) continue;
    if (!props.has(prop.name)) props.set(prop.name, prop);
  }

  const startProp = props.get('DTSTART');
  if (!startProp?.value) return null;

  const start = parseIcsDate(startProp.value, startProp.params, timezone);
  if (!start?.date || Number.isNaN(start.date.getTime())) return null;

  const endProp = props.get('DTEND');
  const end = endProp?.value ? parseIcsDate(endProp.value, endProp.params, timezone) : null;
  const durationMs = end?.date ? Math.max(0, end.date.getTime() - start.date.getTime()) : 0;

  return {
    title: decodeIcsText(props.get('SUMMARY')?.value || '未命名日程'),
    location: decodeIcsText(props.get('LOCATION')?.value || ''),
    description: decodeIcsText(props.get('DESCRIPTION')?.value || ''),
    startDate: start.date,
    endDate: end?.date || null,
    durationMs,
    allDay: Boolean(start.allDay),
    rrule: parseRRule(props.get('RRULE')?.value || ''),
    uid: props.get('UID')?.value || '',
  };
}

function parseIcsProperty(line) {
  const colon = line.indexOf(':');
  if (colon < 0) return null;

  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const parts = head.split(';');
  const name = parts.shift()?.trim().toUpperCase();
  if (!name) return null;

  const params = {};
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim().toUpperCase();
    const rawValue = part.slice(eq + 1).trim();
    params[key] = rawValue.replace(/^"|"$/g, '');
  }

  return { name, params, value };
}

function parseIcsDate(value, params = {}, timezone = DEFAULT_TIMEZONE) {
  const raw = String(value || '').trim();
  const match = raw.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?(Z)?$/);
  if (!match) return null;

  const [, year, month, day, hour = '00', minute = '00', second = '00', utcFlag] = match;
  const isDateOnly = params.VALUE?.toUpperCase() === 'DATE' || !raw.includes('T');
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const h = Number(hour);
  const min = Number(minute);
  const sec = Number(second || '00');

  if (utcFlag) {
    return {
      date: new Date(Date.UTC(y, m - 1, d, h, min, sec)),
      allDay: false,
    };
  }

  const tzid = params.TZID || timezone;
  return {
    date: zonedTimeToUtc(y, m, d, h, min, sec, tzid),
    allDay: isDateOnly,
  };
}

function parseRRule(value) {
  if (!value) return null;
  const rule = {};
  for (const part of String(value).split(';')) {
    const [key, raw] = part.split('=');
    if (!key || raw == null) continue;
    rule[key.trim().toUpperCase()] = raw.trim().toUpperCase();
  }
  return rule.FREQ ? rule : null;
}

function expandRecurringEvent(event, windowStart, windowEnd, timezone) {
  const rule = event.rrule;
  const freq = rule?.FREQ;
  const interval = Math.max(1, Number(rule?.INTERVAL || 1));
  const count = Number.isFinite(Number(rule?.COUNT)) ? Math.max(1, Number(rule.COUNT)) : null;
  const until = rule?.UNTIL ? parseIcsDate(rule.UNTIL, {}, timezone)?.date : null;
  const endLimit = until && until < windowEnd ? until : windowEnd;
  const cap = Math.min(count || 200, 200);

  if (freq === 'DAILY') return expandFixedInterval(event, windowStart, endLimit, interval, DAY_MS, count, cap);
  if (freq === 'WEEKLY') {
    const byDay = parseByDay(rule.BYDAY);
    if (byDay.length > 1) return expandWeeklyByDay(event, windowStart, endLimit, interval, byDay, timezone, count, cap);
    return expandFixedInterval(event, windowStart, endLimit, interval, 7 * DAY_MS, count, cap);
  }

  return [event];
}

function expandFixedInterval(event, windowStart, endLimit, interval, stepMs, count, cap) {
  const occurrences = [];
  const diff = Math.max(0, windowStart.getTime() - event.startDate.getTime());
  const startIndex = Math.max(0, Math.floor(diff / stepMs / interval) - 1);
  let cursor = addOccurrenceStep(event.startDate, startIndex * interval * stepMs);
  let index = startIndex;

  while (cursor <= endLimit && occurrences.length < cap) {
    if (!count || index < count) occurrences.push(cloneOccurrence(event, cursor));
    index += 1;
    cursor = addOccurrenceStep(cursor, interval * stepMs);
    if (count && index >= count) break;
  }

  return occurrences;
}

function expandWeeklyByDay(event, windowStart, endLimit, interval, byDay, timezone, count, cap) {
  const occurrences = [];
  const base = getZonedParts(event.startDate, timezone);
  const baseSerial = dateSerial(base);
  const baseWeekSerial = weekStartSerial(baseSerial);
  const start = getZonedParts(new Date(Math.max(windowStart.getTime() - 7 * DAY_MS, event.startDate.getTime())), timezone);
  let serial = count ? baseSerial : Math.max(baseSerial, dateSerial(start));
  const endSerial = dateSerial(getZonedParts(endLimit, timezone)) + 1;
  let generated = 0;

  while (serial <= endSerial && occurrences.length < cap) {
    const parts = partsFromSerial(serial);
    const weekIndex = Math.floor((weekStartSerial(serial) - baseWeekSerial) / 7);
    const dow = weekdayFromSerial(serial);
    const isCandidate = weekIndex >= 0 && weekIndex % interval === 0 && byDay.includes(dow);

    if (isCandidate) {
      const occurrenceStart = zonedTimeToUtc(parts.year, parts.month, parts.day, base.hour, base.minute, base.second, timezone);
      if (occurrenceStart >= event.startDate) {
        const occurrence = cloneOccurrence(event, occurrenceStart);
        if ((!count || generated < count) && eventIntersectsWindow(occurrence, windowStart, endLimit)) {
          occurrences.push(occurrence);
        }
        generated += 1;
      }
      if (count && generated >= count) break;
    }

    serial += 1;
  }

  return occurrences;
}

function cloneOccurrence(event, startDate) {
  return {
    ...event,
    startDate,
    endDate: event.endDate ? new Date(startDate.getTime() + event.durationMs) : null,
  };
}

function eventIntersectsWindow(event, windowStart, windowEnd) {
  const end = event.endDate
    || new Date(event.startDate.getTime() + (event.allDay ? DAY_MS : 0));
  if (end.getTime() === event.startDate.getTime()) {
    return event.startDate >= windowStart && event.startDate <= windowEnd;
  }
  return end >= windowStart && event.startDate <= windowEnd;
}

function toPublicEvent(event, timezone, now) {
  return {
    title: event.title,
    start: event.startDate.toISOString(),
    end: event.endDate ? event.endDate.toISOString() : null,
    allDay: event.allDay,
    location: event.location || '',
    description: event.description ? event.description.slice(0, 180) : '',
    time: formatEventTime(event, timezone, now),
    source: 'calendar',
  };
}

function formatEventTime(event, timezone, now) {
  const startKey = dateKey(event.startDate, timezone);
  const today = dateKey(now, timezone);
  const tomorrow = dateKey(new Date(now.getTime() + DAY_MS), timezone);
  const dateLabel = startKey === today ? '今天'
    : startKey === tomorrow ? '明天'
      : formatZonedDate(event.startDate, timezone);

  if (event.allDay) return `${dateLabel} 全天`;

  const start = formatZonedTime(event.startDate, timezone);
  const end = event.endDate && dateKey(event.endDate, timezone) === startKey
    ? `-${formatZonedTime(event.endDate, timezone)}`
    : '';
  return `${dateLabel} ${start}${end}`;
}

function decodeIcsText(value) {
  return String(value || '')
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseByDay(value = '') {
  if (!value) return [];
  const days = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  return value
    .split(',')
    .map(item => item.replace(/^[+-]?\d+/, '').trim().toUpperCase())
    .map(item => days[item])
    .filter(day => Number.isInteger(day));
}

function zonedTimeToUtc(year, month, day, hour, minute, second, timeZone) {
  const desiredUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const guess = new Date(desiredUtc);
  const actual = getZonedParts(guess, timeZone);
  const actualUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second);
  return new Date(desiredUtc - (actualUtc - desiredUtc));
}

function getZonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const value = type => Number(parts.find(part => part.type === type)?.value);
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute'),
    second: value('second'),
  };
}

function dateKey(date, timeZone) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function formatZonedDate(date, timeZone) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    month: 'numeric',
    day: 'numeric',
  }).format(date);
}

function formatZonedTime(date, timeZone) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

function dateSerial(parts) {
  return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / DAY_MS);
}

function partsFromSerial(serial) {
  const date = new Date(serial * DAY_MS);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function weekdayFromSerial(serial) {
  return new Date(serial * DAY_MS).getUTCDay();
}

function weekStartSerial(serial) {
  return serial - weekdayFromSerial(serial);
}

function addOccurrenceStep(date, stepMs) {
  return new Date(date.getTime() + stepMs);
}

function trimEnv(name) {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : '';
}

function readIntEnv(name, fallback) {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.floor(value);
}

function readPositiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}
