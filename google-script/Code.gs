/**
 * Бот «Свет 3.1» — часть в Google Apps Script.
 * Отвечает в Telegram мгновенно, рассылает изменения графика и сигналы датчика света.
 * График присылает GitHub Actions (scrape.py) раз в 10 минут.
 */

// ===================== НАСТРОЙКИ — заполни =====================
const CONFIG = {
  BOT_TOKEN: 'ВСТАВЬ_ТОКЕН_ОТ_BOTFATHER',
  SECRET: 'ПРИДУМАЙ_ДЛИННЫЙ_СЕКРЕТ_БЕЗ_ПРОБЕЛОВ',
  WEBAPP_URL: 'ВСТАВЬ_АДРЕС_ВЕБ-ПРИЛОЖЕНИЯ_(заканчивается_на_/exec)',
  GROUP: '3.1', // запасная; фактическую группу присылает GitHub по адресу
  LINE: 2,       // для совместимости, не трогать
  CITY: 'Одесса',
  SOC_ALERTS: [70, 50, 30], // напоминания о заряде Bluetti — только тебе в личку
  GH_TOKEN: '',                          // ключ GitHub (Actions: Read and write) — см. README
  GH_REPO: 'alvenseenaren/kroshapower_bot',
  REMIND_MINUTES: 10,                    // напоминание за N минут до отключения (0 — выключить)
  SAD_MESSAGES: false,                   // true — в начале отключения «Свет выключили» с грустной фразой
  CHECK_MINUTES: 10,                     // как часто проверять сайт ДТЭК: 5, 10, 15 или 30
  QUOTES: true,                          // true — к графику добавлять случайную «мудрость дня»
};
// ===============================================================

const TZ = 'Europe/Kiev';
const PROPS = PropertiesService.getScriptProperties();
const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const LIGHT_RE = /(есть|є|нет|нема|немає|дали|дадут|дадуть|включили|выключили)[^\n]{0,15}(свет|света|світло|світла)(?![а-яіїєґ])|(свет|света|світло|світла)(?![а-яіїєґ])[^\n]{0,15}(есть|є|нет|нема|немає|дали|дадут|дадуть|включили|выключили)|^\s*(свет|світло)\s*\?/i;
// «Свет когда?», «когда дадут», «во сколько выключат»
const WHEN_RE = /(когда|коли|во сколько|о котрій|о которой)[^\n]{0,20}(свет|світло|света|світла|дадут|дадуть|включат|увімкнуть|выключат|вимкнуть|отключат|відключать)|(свет|світло)(?![а-яіїєґ])[^\n]{0,12}(когда|коли)/i;
// Утверждение «света нет» (без вопросительного знака)
const NO_LIGHT_RE = /(нет|нема|немає|пропал|пропало|вырубили|выключили|отключили|вимкнули|зник|зникло)[^\n]{0,12}(свет|света|світл)|(свет|света|світл)[а-яіїєґ]*[^\n]{0,12}(нет|нема|немає|пропал|вырубили|выключили|отключили|вимкнули|зник)/i;

const MISMATCH_PHRASES = [
  'Я смотрю в график, а не в окно 🙈',
  'Без датчика я вижу только бумажку ДТЭК, а бумажка уверяет, что свет есть 📄',
  'Видимо, у ДТЭК свои планы на ваш вечер 🫠',
  'График говорит одно, жизнь — другое. Классика ⚡',
];
const OFFTOPIC_PHRASES = [
  'Я бот про свет. Не про это. Вообще не про это ⚡',
  'Слушай, я тут по электричеству. Остальное — не мой участок 🛠',
  'Ещё один вопрос не про свет — и я уйду в аварийное отключение 🔌',
  'Ну ты нашёл, кого спросить 🙄 Я знаю только график.',
  'Мне за это не платят. Мне вообще не платят ⚡',
  'Спроси «когда свет?» — отвечу. На это — нет 😤',
  'Я кот в каске, а не справочная 🐱⛑',
  'Без света и без комментариев 🌚',
  'Отстань, я график караулю 📋',
  'Моя зона ответственности — розетки. Твой вопрос в неё не влезает 🔌',
];
// «Мудрость дня» — добавляется к графику (/graph и рассылка изменений)
const WISDOM_QUOTES = [
  'Сегодня не каждый может посмотреть в завтрашний график. Вернее, посмотреть могут не только лишь все, мало кто может это сделать, потому что он ещё не вышел.',
  'Свет будет. Но не всегда. А когда не будет — будет не свет.',
  'Я хочу, чтобы мы двигались в будущее, где группа 3.1 думает о будущем, но в будущем, где есть свет.',
  'Отключения у нас будут по графику. А когда графика нет — будет график без графика.',
  'Темно бывает тогда, когда не светло. Это не я сказал, это ДТЭК сказал, а я повторил.',
  'Не все могут включить чайник. Вернее, включить могут все, но вскипит не только лишь у всех.',
  'Я скажу один раз, а потом повторю два раза: свет дадут тогда, когда его дадут.',
  'Зимой будут отключения, потому что зима. А летом будут отключения, потому что лето.',
];
function wisdom() {
  return CONFIG.QUOTES ? '\n\n💬 <i>Мудрость дня:</i>\n«' + escapeHtml(pick(WISDOM_QUOTES)) + '»' : '';
}
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }


// ---------------------------------------------------------------- вход
function doPost(e) {
  try {
    if (!e || !e.parameter || e.parameter.key !== CONFIG.SECRET) return out('bad key');
    const body = JSON.parse(e.postData.contents);
    if (body.update_id !== undefined) handleUpdate(body);
    else if (body.type === 'schedule') handleSchedule(body);
  } catch (err) {
    console.error(err && err.stack || err);
  }
  return out('ok');
}

// Датчик света: .../exec?key=СЕКРЕТ&power=off  (или power=on)
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.key !== CONFIG.SECRET) return out('bad key');
  if (p.power === 'on' || p.power === 'off') {
    setPower(p.power === 'on');
    return out('ok');
  }
  return out('use ?key=...&power=on|off');
}

function out(text) {
  return HtmlService.createHtmlOutput(text); // ContentService даёт 302, и Telegram повторяет сообщения
}

// ---------------------------------------------------------------- хранилище
function getJson(name, def) {
  const v = PROPS.getProperty(name);
  return v ? JSON.parse(v) : def;
}
function setJson(name, value) {
  PROPS.setProperty(name, JSON.stringify(value));
}
function withLock(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// ---------------------------------------------------------------- Telegram
function tg(method, payload) {
  const r = UrlFetchApp.fetch('https://api.telegram.org/bot' + CONFIG.BOT_TOKEN + '/' + method, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  return JSON.parse(r.getContentText());
}
function send(chatId, text, replyTo) {
  const p = { chat_id: chatId, text: text, parse_mode: 'HTML', disable_web_page_preview: true };
  if (replyTo) p.reply_to_message_id = replyTo;
  const r = tg('sendMessage', p);
  if (!r.ok) console.warn('sendMessage', chatId, r.description);
  // бота удалили из чата — убираем чат из рассылки
  if (!r.ok && r.error_code === 403) {
    withLock(function () {
      const chats = getJson('CHATS', {});
      delete chats[String(chatId)];
      setJson('CHATS', chats);
    });
  }
  return r;
}
function escapeHtml(t) {
  return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function broadcast(text) {
  const chats = getJson('CHATS', {});
  Object.keys(chats).forEach(function (id) { send(id, text); });
}

// ---------------------------------------------------------------- время и график
function fmt(date, pattern) { return Utilities.formatDate(date, TZ, pattern); }
function todayIso() { return fmt(new Date(), 'yyyy-MM-dd'); }
function tomorrowIso() { return fmt(new Date(Date.now() + 24 * 3600 * 1000), 'yyyy-MM-dd'); }
function nowSlot() {
  const n = new Date();
  return Number(fmt(n, 'H')) * 2 + (Number(fmt(n, 'm')) >= 30 ? 1 : 0);
}
function pad(n) { return (n < 10 ? '0' : '') + n; }
function slotTime(i) { return i >= 48 ? '24:00' : pad(Math.floor(i / 2)) + ':' + (i % 2 ? '30' : '00'); }

// s — строка из 48 символов: 1 свет есть, 0 нет, ? возможно
function intervals(s, ch) {
  const res = [];
  let start = -1;
  for (let i = 0; i <= s.length; i++) {
    const c = i < s.length ? s[i] : 'end';
    if (c === ch && start < 0) start = i;
    else if (c !== ch && start >= 0) { res.push(slotTime(start) + '–' + slotTime(i)); start = -1; }
  }
  return res;
}

function dayTitle(iso) {
  const parts = iso.split('-');
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 12);
  const base = parts[2] + '.' + parts[1] + ' (' + WEEKDAYS[d.getDay()] + ')';
  if (iso === todayIso()) return 'Сегодня, ' + base;
  if (iso === tomorrowIso()) return 'Завтра, ' + base;
  return base;
}

function renderDay(iso, s) {
  // Периоды подряд с длительностью; для сегодня — что сейчас и сколько ждать
  const icon = { '1': '🟢', '0': '🔴', '?': '🟡' };
  const label = { '1': 'свет есть', '0': 'без света', '?': 'возможно отключение' };
  const labelPast = { '1': 'свет был', '0': 'света не было', '?': 'было возможно отключение' };
  const isToday = iso === todayIso();
  const now = isToday ? nowSlot() : -1;
  const offSlots = s.split('0').length - 1;
  const lines = ['<b>' + dayTitle(iso) + '</b>' + (offSlots ? ' · без света ' + fmtDuration(offSlots * 30 * 60000) : '')];
  if (s.indexOf('0') < 0 && s.indexOf('?') < 0) {
    lines.push('🟢 Отключений нет, свет весь день');
    return lines.join('\n');
  }
  let start = 0;
  for (let i = 1; i <= 48; i++) {
    if (i === 48 || s[i] !== s[start]) {
      const cur = now >= start && now < i;
      const past = isToday && i <= now;
      const row = icon[s[start]] + ' ' + slotTime(start) + '–' + slotTime(i) + '  ' + (past ? labelPast : label)[s[start]] +
        ' (' + fmtDuration((i - start) * 30 * 60000) + ')';
      lines.push(cur ? '<b>' + row + ' ◀ сейчас</b>' : row);
      start = i;
    }
  }
  return lines.join('\n');
}

function freshDays(sched) {
  const t = todayIso(), res = {};
  Object.keys((sched && sched.days) || {}).sort().forEach(function (d) {
    if (d >= t) res[d] = sched.days[d];
  });
  return res;
}

function currentGroup() {
  const sched = getJson('SCHEDULE', null);
  return (sched && sched.group) || CONFIG.GROUP;
}
function currentLine() {
  const sched = getJson('SCHEDULE', null);
  return (sched && sched.line) || CONFIG.LINE || 1;
}

function renderSchedule(withBluetti) {
  const sched = getJson('SCHEDULE', null);
  const head = '⚡ <b>График отключений</b>';
  if (!sched) return head + '\nГрафик ещё ни разу не загружался. Проверь GitHub Actions.';
  const days = freshDays(sched);
  const keys = Object.keys(days);
  let body = keys.length
    ? keys.map(function (d) { return renderDay(d, days[d]); }).join('\n\n')
    : 'Графика на сегодня/завтра нет — похоже, отключения по графику не применяются.';
  const cd = countdownBlock();
  // Есть ли свет прямо сейчас: по датчику/Bluetti, если подключены, иначе по графику
  const power = getJson('POWER', null), sn = scheduleNow();
  const lightNow = power ? power.on : sn.state !== '0';
  const status = lightNow ? '💡 <b>Сейчас свет есть</b>' : '🌑 <b>Сейчас света нет</b>';
  const waitTomorrow = keys.indexOf(tomorrowIso()) < 0 ? '\n\n📅 На завтра график ждём, как только появится — я сообщу' : '';
  const bl = withBluetti ? bluettiLine() : '';
  const banner = [regimeBanner(), outageBanner()].filter(Boolean).join('\n');
  return head + (banner ? '\n\n' + banner : '') + '\n\n' + status + (cd ? '\n' + cd : '') + (bl ? '\n' + bl : '') + '\n\n' + body + waitTomorrow + '\n\n' + scheduleAge(sched);
}

function scheduleAge(sched) {
  const at = sched.fetched_at ? new Date(sched.fetched_at) : null;
  const parts = [];
  if (sched.update) parts.push('ДТЭК обновил: ' + sched.update);
  if (at) {
    const min = Math.round((Date.now() - at.getTime()) / 60000);
    parts.push('проверено ' + (min < 1 ? 'только что' : min + ' мин назад'));
  }
  let s = '<i>' + parts.join(' · ') + '</i>';
  if (at && Date.now() - at.getTime() > 60 * 60000) s += '\n⏳ Давно не удавалось обновить график, данные могут быть устаревшими.';
  return s;
}

// Что говорит график прямо сейчас
function scheduleNow() {
  const sched = getJson('SCHEDULE', null);
  if (!sched) return { state: null };
  const days = freshDays(sched), t = todayIso();
  if (!days[t]) return { state: '1', noSchedule: true };
  let s = days[t];
  const tm = Object.keys(days).filter(function (d) { return d > t; })[0];
  if (tm) s += days[tm];
  const i = nowSlot(), cur = s[i];
  let j = i;
  while (j < s.length && s[j] === cur) j++;
  const n = new Date(), nowMin = Number(fmt(n, 'H')) * 60 + Number(fmt(n, 'm'));
  const when = function (k) {
    return (k >= 48 ? 'завтра в ' : 'в ') + slotTime(k % 48) + ' (через ' + fmtDuration((k * 30 - nowMin) * 60000) + ')';
  };
  const res = { state: cur, change: j < s.length ? when(j) : null, nextOff: null };
  if (cur === '1') {
    for (let k = i; k < s.length; k++) if (s[k] === '0') { res.nextOff = when(k); break; }
  }
  return res;
}

// Строка «До выключения / До включения: 1 ч 58 мин»
function countdownBlock() {
  const sched = getJson('SCHEDULE', null);
  if (!sched) return '';
  const days = freshDays(sched), t = todayIso();
  if (!days[t]) return '';
  let s = days[t];
  const tm = Object.keys(days).filter(function (d) { return d > t; })[0];
  if (tm) s += days[tm];
  const n = new Date(), nowMin = Number(fmt(n, 'H')) * 60 + Number(fmt(n, 'm'));
  const i = Math.floor(nowMin / 30), cur = s[i];
  let a = i, b = i;
  while (a > 0 && s[a - 1] === cur) a--;
  while (b < s.length && s[b] === cur) b++;
  if (cur === '1' && b >= s.length) return tm ? '💡 Свет есть, отключений по графику больше нет' : '💡 Сегодня отключений по графику больше нет';
  const left = fmtDuration((b * 30 - nowMin) * 60000);
  const at = (b >= 48 ? 'завтра в ' : 'в ') + slotTime(b % 48);
  if (cur === '0') return '🔌 <b>До включения: ' + left + '</b> (' + at + ')';
  if (cur === '?') return '🟡 <b>Возможное отключение ещё ' + left + '</b> (до ' + slotTime(b % 48) + ')';
  return '💡 <b>До выключения: ' + left + '</b> (' + at + ')';
}

function fmtDuration(ms) {
  const m = Math.floor(ms / 60000), h = Math.floor(m / 60);
  if (!h) return m + ' мин';
  return m % 60 ? h + ' ч ' + (m % 60) + ' мин' : h + ' ч';
}

function lightReport(skipPowerLine) {
  const power = getJson('POWER', null);
  const sch = scheduleNow();
  const lines = [];
  if (power) {
    if (!skipPowerLine) {
      const since = new Date(power.since);
      const dur = fmtDuration(Date.now() - since.getTime());
      lines.push(power.on
        ? '💡 <b>Свет есть</b> (уже ' + dur + ', с ' + fmt(since, 'HH:mm') + ')'
        : '🌑 <b>Света нет</b> (уже ' + dur + ', с ' + fmt(since, 'HH:mm') + ')');
    }
    if (!power.on && sch.state === '1' && !sch.noSchedule) lines.push('⚠️ По графику свет должен быть — похоже на аварию');
  } else if (sch.state === null) {
    lines.push('График пока не загружен, попробуй через пару минут.');
  } else if (sch.noSchedule) {
    lines.push('💡 <b>По графику свет есть</b> — отключений на сегодня нет');
  } else if (sch.state === '0') {
    lines.push('🌑 <b>По графику сейчас света нет</b>');
  } else if (sch.state === '?') {
    lines.push('🟡 <b>По графику сейчас возможно отключение</b>');
  } else {
    lines.push('💡 <b>По графику сейчас свет есть</b>');
  }
  // Отсчёт по графику показываем, только если факт совпадает с графиком (иначе он сбивает с толку)
  const agrees = !power || (power.on ? sch.state !== '0' : sch.state === '0');
  const cd = agrees ? countdownBlock() : '';
  if (cd) lines.push(cd);
  const banner = [regimeBanner(), outageBanner()].filter(Boolean).join('\n');
  if (banner) lines.unshift(banner);
  const days = freshDays(getJson('SCHEDULE', null));
  if (getJson('SCHEDULE', null) && !days[tomorrowIso()]) lines.push('📅 На завтра график ждём, как только появится — я сообщу');
  return lines.join('\n');
}

// ---------------------------------------------------------------- облако Bluetti
// Неофициальный API облака Bluetti — тот же, что у официальной интеграции Home Assistant.
// Напряжения сети там нет, есть мощность с сети (GridAllTotalPower), нагрузка и заряд.
const BLUETTI = {
  SSO: 'https://sso.bluettipower.com',
  CLIENT_ID: 'HomeAssistant',
  CLIENT_SECRET: 'SG9tZUFzc2lzdGFudA==',
  REDIRECT: 'https://my.home-assistant.io/redirect/oauth',
  GATEWAYS: ['https://gw.bluettipower.com', 'https://gwde.bluettipower.com', 'https://gwus.bluettipower.com'],
  GRID_W: 20,   // с сети идёт больше 20 Вт — свет есть
  LOAD_W: 20,   // нагрузка больше 20 Вт, а с сети 0 — свет пропал
  DEBOUNCE: 2,  // столько опросов подряд, чтобы поверить в смену
};

function bluettiLoginLink() {
  const state = Utilities.getUuid();
  PROPS.setProperty('BLUETTI_STATE', state);
  return BLUETTI.SSO + '/oauth2/grant?response_type=code' +
    '&client_id=' + encodeURIComponent(BLUETTI.CLIENT_ID) +
    '&redirect_uri=' + encodeURIComponent(BLUETTI.REDIRECT) +
    '&state=' + state;
}

// В code из адреса бывает двойное кодирование (%252B) — раскодируем до упора
function fullyDecode(s) {
  for (let i = 0; i < 3; i++) {
    try { const d = decodeURIComponent(s); if (d === s) break; s = d; } catch (e) { break; }
  }
  return s;
}

function tokenRequest(params) {
  const url = BLUETTI.SSO + '/oauth2/token';
  const tries = [
    { payload: Object.assign({ client_id: BLUETTI.CLIENT_ID, client_secret: BLUETTI.CLIENT_SECRET }, params) },
    { payload: params, headers: { Authorization: 'Basic ' + Utilities.base64Encode(BLUETTI.CLIENT_ID + ':' + BLUETTI.CLIENT_SECRET) } },
  ];
  let last = '';
  for (let i = 0; i < tries.length; i++) {
    const r = UrlFetchApp.fetch(url, { method: 'post', payload: tries[i].payload, headers: tries[i].headers || {}, muteHttpExceptions: true });
    last = r.getResponseCode() + ' ' + r.getContentText().slice(0, 200);
    Logger.log('Bluetti token try ' + i + ': ' + last);
    let j = null;
    try { j = JSON.parse(r.getContentText()); } catch (e) {}
    const tok = j && (j.access_token ? j : (j.data && j.data.access_token ? j.data : null));
    if (tok) {
      const t = {
        access: tok.access_token,
        refresh: tok.refresh_token || (getJson('BLUETTI', {}) || {}).refresh,
        expires_at: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
        gateway: (getJson('BLUETTI', {}) || {}).gateway || null,
        host: tok.host || (getJson('BLUETTI', {}) || {}).host || null,
        sn: (getJson('BLUETTI', {}) || {}).sn || null,
        snq: (getJson('BLUETTI', {}) || {}).snq || null,
      };
      setJson('BLUETTI', t);
      return t;
    }
  }
  throw new Error('Bluetti не выдал токен: ' + last);
}

function bluettiFinishLogin(pastedUrl) {
  const m = fullyDecode(String(pastedUrl)).match(/[?&#]code=([^&#\s]+)/);
  if (!m) throw new Error('В ссылке нет code=. Скопируй адрес целиком после входа.');
  // Новый вход — заново находим сервер, серийник и привязываем станцию
  const old = getJson('BLUETTI', {}) || {};
  delete old.sn; delete old.snq; delete old.gateway; delete old.auth;
  setJson('BLUETTI', old);
  // Код может приходить с разной глубиной кодирования — пробуем варианты
  const c = fullyDecode(m[1]);
  const codes = [c, encodeURIComponent(c), encodeURIComponent(encodeURIComponent(c))]
    .filter(function (x, i, arr) { return arr.indexOf(x) === i; });
  let err = null;
  for (let i = 0; i < codes.length; i++) {
    try { tokenRequest({ grant_type: 'authorization_code', code: codes[i], redirect_uri: BLUETTI.REDIRECT }); err = null; break; }
    catch (e) { err = e; }
  }
  if (err) throw err;
  const st = bluettiFetchStates(true);
  ensureBluettiTrigger();
  return st;
}

function bluettiToken() {
  const t = getJson('BLUETTI', null);
  if (!t || !t.access) return null;
  if (Date.now() > t.expires_at - 5 * 60000 && t.refresh) {
    return tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh });
  }
  return t;
}

// Заголовки как в официальной интеграции BLUETTI для Home Assistant
const BLUETTI_AUTH = [
  function (a) { return { Authorization: a, 'x-os': 'open', 'x-app-key': '19974C15BCCBC91B21A8BA71BF5', 'x-app-ver': '1.0.6' }; },
];

function bluettiGet(t, gateway, path, authIdx) {
  const r = UrlFetchApp.fetch(gateway + path, {
    headers: BLUETTI_AUTH[authIdx || 0](t.access),
    muteHttpExceptions: true,
  });
  let j = null;
  try { j = JSON.parse(r.getContentText()); } catch (e) {}
  return { code: r.getResponseCode(), json: j, text: r.getContentText().slice(0, 1500) };
}

// Ищем в ответе пары «имя поля — значение», как бы они ни назывались (fnCode/fnValue и т.п.)
function collectFields(node, out) {
  if (Array.isArray(node)) { node.forEach(function (x) { collectFields(x, out); }); return out; }
  if (!node || typeof node !== 'object') return out;
  const keys = Object.keys(node);
  const nameKey = keys.filter(function (k) { return /^(fnCode|code|name|key|field|fnName|identifier)$/i.test(k) && typeof node[k] === 'string'; })[0];
  const valKey = keys.filter(function (k) { return /value/i.test(k) && k !== nameKey; })[0];
  if (nameKey && valKey !== undefined && !(node[nameKey] in out)) out[node[nameKey]] = node[valKey];
  keys.forEach(function (k) {
    if (typeof node[k] === 'object') collectFields(node[k], out);
    else if (/^(online|isOnline|onlineStatus)$/i.test(k) && !('online' in out)) out.online = node[k];
    else if (/^(GridAllTotalPower|ACLoadAllTotalPower|DCLoadAllTotalPower|PVAllTotalPower|SOC)$/.test(k) && !(k in out)) out[k] = node[k];
  });
  return out;
}

// Облако отдаёт серийник вида «Elite 200 V2…», а deviceStates иногда его не узнаёт.
// Пробуем варианты записи, удачный запоминаем; если ни один — берём данные из списка устройств.
function bluettiSnVariants(sn) {
  const v = [sn];
  const digits = (sn.match(/\d{10,}$/) || [])[0];
  if (digits) { v.push(digits); v.push(digits.slice(1)); }
  if (sn.indexOf(' ') >= 0) v.push('+' + sn.split(' ').map(encodeURIComponent).join('+'));
  const last = sn.split(' ').pop(); if (last) v.push(last);
  return v.filter(function (x, i, a) { return x && a.indexOf(x) === i; });
}

function statesOk(j) {
  const d = j && Array.isArray(j.data) ? j.data[0] : null;
  return !!(d && Array.isArray(d.stateList) && d.stateList.length);
}

function bluettiStates(t, gw, auth) {
  const tried = t.snq ? [t.snq] : bluettiSnVariants(t.sn);
  let res = null;
  for (let i = 0; i < tried.length; i++) {
    // «+» вместо пробелов — так кодируют параметры многие клиенты (в т.ч. aiohttp у Home Assistant)
    const q = tried[i].charAt(0) === '+' ? tried[i].slice(1) : encodeURIComponent(tried[i]);
    res = bluettiGet(t, gw, '/api/bluiotdata/ha/v1/deviceStates?sns=' + q, auth);
    if (statesOk(res.json)) {
      if (t.snq !== tried[i]) { t.snq = tried[i]; setJson('BLUETTI', t); }
      return res;
    }
  }
  // Список устройств (v2/devices) отдаёт устаревшие нули — его не используем
  return res;
}

function bluettiFetchStates(verbose) {
  let t = bluettiToken();
  if (!t) return null;
  const gws = t.gateway ? [t.gateway] : (t.host ? [t.host] : []).concat(BLUETTI.GATEWAYS)
    .filter(function (x, i, arr) { return arr.indexOf(x) === i; });
  const auths = (t.auth !== undefined && t.auth !== null) ? [t.auth] : BLUETTI_AUTH.map(function (_, k) { return k; });
  const errs = [];
  for (let pass = 0; pass < 2; pass++) {
    let expired = false;
    for (let i = 0; i < gws.length; i++) {
      for (let k = 0; k < auths.length; k++) {
        // Сначала узнаём серийник станции, потом спрашиваем её состояние
        if (!t.sn) {
          const dv = bluettiGet(t, gws[i], '/api/bluiotdata/ha/v2/devices', auths[k]);
          const list = dv.json && Array.isArray(dv.json.data) ? dv.json.data : [];
          if (list.length) {
            t.sn = list.map(function (d) { return d.sn; }).filter(Boolean).join(',');
            // Как официальная интеграция: привязываем станцию к «Home Assistant», иначе облако не отдаёт данные
            const bind = UrlFetchApp.fetch(gws[i] + '/api/bluiotdata/ha/v1/bindDevices', {
              method: 'post', contentType: 'application/json',
              payload: JSON.stringify({ bindSnList: t.sn.split(',') }),
              headers: BLUETTI_AUTH[auths[k]](t.access), muteHttpExceptions: true,
            });
            console.log('Bluetti bind: ' + bind.getResponseCode() + ' ' + bind.getContentText().slice(0, 200));
            PROPS.setProperty('BLUETTI_BIND', bind.getResponseCode() + ' ' + bind.getContentText().slice(0, 400));
            setJson('BLUETTI', t);
          } else {
            const mc0 = dv.json && dv.json.msgCode;
            if (mc0 === 805 || mc0 === 800) expired = true;
            errs.push(gws[i].replace('https://', '') + ' devices: ' + (mc0 !== undefined && mc0 !== null ? mc0 : dv.code) +
              (mc0 === 805 || mc0 === 803 ? '' : ' ' + dv.text.slice(0, 150)));
            continue;
          }
        }
        const res = bluettiStates(t, gws[i], auths[k]);
        const mc = res.json && res.json.msgCode;
        if (mc === 805 || mc === 800) expired = true;
        if (res.code === 200 && res.json && (mc === 0 || mc === '0' || mc === undefined) && res.json.data) {
          const f = collectFields(res.json.data, {});
          // Станция вне сети отдаёт только online:0 — это тоже рабочий ответ
          if ('GridAllTotalPower' in f || 'SOC' in f || 'online' in f) {
            if (t.gateway !== gws[i] || t.auth !== auths[k]) { t.gateway = gws[i]; t.auth = auths[k]; setJson('BLUETTI', t); }
            if (verbose) console.log(JSON.stringify(res.json).slice(0, 2000));
            PROPS.setProperty('BLUETTI_RAW', JSON.stringify(res.json).slice(0, 1500));
            return f;
          }
        }
        errs.push(gws[i].replace('https://', '') + '#' + auths[k] + ': ' + (mc !== undefined && mc !== null ? mc : res.code) + (mc === 805 || mc === 803 ? '' : ' ' + res.text.slice(0, 150)));
      }
    }
    if (!(expired && pass === 0 && t.refresh)) break;
    try { t = tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh }); } catch (e) { errs.push('refresh: ' + e.message.slice(0, 120)); break; }
  }
  throw new Error('Не удалось получить данные станции. ' + errs.join('; '));
}

function num(v) { const n = Number(v); return isNaN(n) ? null : n; }

// Вызывается триггером раз в минуту
function pollBluetti() {
  let f;
  try { f = bluettiFetchStates(false); } catch (err) { console.warn(err.message); f = { error: true }; }
  if (!f) return;
  const grid = num(f.GridAllTotalPower), ac = num(f.ACLoadAllTotalPower) || 0, dc = num(f.DCLoadAllTotalPower) || 0;
  const offline = f.error || f.online === false || f.online === 0 || f.online === '0' || grid === null;
  let guess = null; // true — свет есть, false — нет, null — непонятно
  if (offline) guess = 'offline';
  else if (grid >= BLUETTI.GRID_W) guess = true;
  else if (ac + dc >= BLUETTI.LOAD_W) guess = false;

  if (!offline && num(f.SOC) > 0) checkSocAlerts(num(f.SOC), grid);
  const st = getJson('BLUETTI_STATE_LIVE', { pending: null, count: 0 });
  st.last = { grid: grid, load: ac + dc, soc: num(f.SOC), at: new Date().toISOString(), offline: !!offline };
  if (guess === null) { st.pending = null; st.count = 0; setJson('BLUETTI_STATE_LIVE', st); return; }
  if (st.pending === guess) st.count++; else { st.pending = guess; st.count = 1; }
  setJson('BLUETTI_STATE_LIVE', st);
  if (st.count < BLUETTI.DEBOUNCE) return;

  if (guess === 'offline') {
    if (!st.offlineNotified) {
      st.offlineNotified = true;
      setJson('BLUETTI_STATE_LIVE', st);
      const owner = PROPS.getProperty('OWNER');
      if (owner) send(owner, '📡 Станция Bluetti не на связи с облаком. Возможно, пропал свет вместе с интернетом, или просто сбой связи.');
    }
    return;
  }
  if (st.offlineNotified) { st.offlineNotified = false; setJson('BLUETTI_STATE_LIVE', st); }
  setPower(guess);
}

// Заряд опустился ниже 70/50/30% — пишем только владельцу (тому, кто подключал /bluetti)
function checkSocAlerts(soc, grid) {
  const owner = PROPS.getProperty('OWNER');
  if (!owner || soc === null) return;
  const sent = getJson('SOC_SENT', []);
  let changed = false;
  (CONFIG.SOC_ALERTS || []).slice().sort(function (a, b) { return b - a; }).forEach(function (t) {
    const i = sent.indexOf(t);
    if (soc <= t && i < 0) {
      sent.push(t); changed = true;
      send(owner, '🔋 <b>Заряд Bluetti ' + soc + '%</b> — опустился ниже ' + t + '%' +
        (grid !== null && grid < BLUETTI.GRID_W ? '\nСтанция работает от батареи.' : ''));
    } else if (soc >= t + 5 && i >= 0) {
      sent.splice(i, 1); changed = true; // зарядилась обратно — напомним снова в следующий раз
    }
  });
  if (changed) setJson('SOC_SENT', sent);
}

function ensureBluettiTrigger() {
  const exists = ScriptApp.getProjectTriggers().some(function (tr) { return tr.getHandlerFunction() === 'pollBluetti'; });
  if (!exists) ScriptApp.newTrigger('pollBluetti').timeBased().everyMinutes(1).create();
}

// Запусти один раз вручную, чтобы выключить Bluetti: убирает опрос и строку в /graph.
// Включить обратно — снова /bluetti в личке с ботом.
function disableBluetti() {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    if (tr.getHandlerFunction() === 'pollBluetti') ScriptApp.deleteTrigger(tr);
  });
  ['BLUETTI', 'BLUETTI_STATE_LIVE', 'SOC_SENT', 'BLUETTI_RAW', 'BLUETTI_BIND'].forEach(function (k) { PROPS.deleteProperty(k); });
  console.log('Bluetti выключен');
}

function bluettiLine() {
  const live = getJson('BLUETTI_STATE_LIVE', null);
  if (!live || !live.last) return '';
  const l = live.last;
  const age = Math.round((Date.now() - new Date(l.at).getTime()) / 60000);
  if (l.offline) return '🔋 Bluetti: станция не в сети — нет Wi-Fi или облака (' + (age < 1 ? 'только что' : age + ' мин назад') + ')';
  return '🔋 Bluetti: ' + (l.soc !== null ? l.soc + '%' : '?') + ', с сети ' + l.grid + ' Вт, нагрузка ' + l.load + ' Вт';
}


// Ответ на «когда свет?»: только время по графику и баннеры
function whenReport() {
  const lines = [];
  const banner = [regimeBanner(), outageBanner()].filter(Boolean).join('\n');
  if (banner) lines.push(banner);
  const sch = scheduleNow();
  if (sch.state === null) lines.push('График пока не загружен, попробуй через пару минут.');
  else if (sch.noSchedule) lines.push('💡 На сегодня отключений по графику нет.');
  else lines.push(countdownBlock() || '💡 Отключений по графику больше нет.');
  const days = freshDays(getJson('SCHEDULE', null));
  if (getJson('SCHEDULE', null) && !days[tomorrowIso()]) lines.push('📅 На завтра график ждём, как только появится — я сообщу');
  return lines.join('\n');
}

// Кто-то пишет «света нет»: сверяем с графиком
function noLightReply() {
  const sch = scheduleNow();
  const banner = [regimeBanner(), outageBanner()].filter(Boolean).join('\n');
  if (sch.state === '0') return (banner ? banner + '\n' : '') + '🌑 Да, по графику сейчас отключение.\n' + countdownBlock();
  if (banner) return banner;
  return '🤔 По графику свет сейчас должен быть. Если его нет — похоже на аварию или внеплановое отключение. ' +
    'Проверьте свой адрес на сайте ДТЭК (данные там обновляются примерно за 15 минут).\n\n<i>' + pick(MISMATCH_PHRASES) + '</i>';
}

function botId() { return CONFIG.BOT_TOKEN.split(':')[0]; }
function botUsername() {
  let u = PROPS.getProperty('BOT_USERNAME');
  if (!u) { const r = tg('getMe', {}); u = r.ok ? r.result.username : ''; if (u) PROPS.setProperty('BOT_USERNAME', u); }
  return u;
}
// К боту обратились: ответили на его сообщение или упомянули @бота
function addressedToBot(msg, text) {
  const r = msg.reply_to_message;
  if (r && r.from && String(r.from.id) === botId()) return true;
  const u = botUsername();
  return !!u && text.toLowerCase().indexOf('@' + u.toLowerCase()) >= 0;
}

// ---------------------------------------------------------------- события
function handleUpdate(u) {
  // Telegram иногда присылает одно и то же повторно — отвечаем один раз
  const cache = CacheService.getScriptCache();
  const key = 'u' + u.update_id;
  if (cache.get(key)) return;
  cache.put(key, '1', 21600);

  const msg = u.message;
  if (!msg || !msg.text) return;
  const chatId = String(msg.chat.id);
  const text = msg.text.trim();
  const cmd = text.charAt(0) === '/' ? text.split(/\s+/)[0].split('@')[0].toLowerCase() : '';

  if (cmd === '/start' || cmd === '/help') {
    withLock(function () {
      const chats = getJson('CHATS', {});
      chats[chatId] = msg.chat.title || (msg.chat.type === 'private' ? 'личка' : true);
      setJson('CHATS', chats);
    });
    send(chatId,
      'Я слежу за графиком отключений ДТЭК (' + (CONFIG.CITY || 'Одесса') + '), группа ' + currentGroup() + '.\n\n' +
      '/svet — есть ли сейчас свет (или просто напиши «есть свет?»)\n' +
      '/graph — график на сегодня и завтра\n' +
      '/stop — не присылать сюда уведомления\n\n' +
      'Уведомления в этот чат включены.');
  } else if (cmd === '/bluettiraw' && msg.chat.type === 'private' && PROPS.getProperty('OWNER') === chatId) {
    let devs = '—';
    try {
      const t = bluettiToken();
      if (t && t.gateway) devs = bluettiGet(t, t.gateway, '/api/bluiotdata/ha/v2/devices', t.auth || 0).text;
    } catch (e) { devs = 'ошибка: ' + e.message; }
    send(chatId, 'Устройства: ' + escapeHtml(devs.slice(0, 1200)) + '\n\nПривязка: ' + escapeHtml(PROPS.getProperty('BLUETTI_BIND') || '—') + '\n\nОтвет станции: ' + escapeHtml(PROPS.getProperty('BLUETTI_RAW') || '—'));
  } else if (cmd === '/bluetti' || (!cmd && msg.chat.type === 'private' && /[?&]code=/.test(fullyDecode(text)))) {
    if (msg.chat.type !== 'private') { send(chatId, 'Подключать Bluetti можно только в личке с ботом.'); return; }
    const owner = PROPS.getProperty('OWNER');
    if (owner && owner !== chatId) { send(chatId, 'Bluetti уже подключил другой пользователь.'); return; }
    if (cmd) {
      PROPS.setProperty('OWNER', chatId);
      send(chatId,
        '1. Открой ссылку и войди в аккаунт Bluetti:\n' + bluettiLoginLink() + '\n\n' +
        '2. Тебя перекинет на страницу Home Assistant — это нормально. Скопируй <b>адрес этой страницы целиком</b> (в нём есть code=) и пришли его сюда.');
      return;
    }
    try {
      bluettiFinishLogin(text);
      pollBluetti();
      send(chatId, '✅ Bluetti подключён. Теперь проверяю станцию раз в минуту.\n' + bluettiLine());
    } catch (err) {
      send(chatId, '❌ Не получилось: ' + String(err.message).replace(/[<>&]/g, '') + '\n\nПопробуй ещё раз: /bluetti (ссылка одноразовая). Если повторится — перешли это сообщение Claude.');
    }
  } else if (cmd === '/say' || cmd === '/chats') {
    // Писать от имени бота может только владелец, в личке. Владелец — кто первым использовал /say или /bluetti.
    if (msg.chat.type !== 'private') return;
    let owner = PROPS.getProperty('OWNER');
    if (!owner) { PROPS.setProperty('OWNER', chatId); owner = chatId; }
    if (owner !== chatId) { send(chatId, 'Эта команда только для хозяина бота.'); return; }
    const chats = getJson('CHATS', {});
    const groups = Object.keys(chats).filter(function (id) { return Number(id) < 0; });
    if (cmd === '/chats' || text.trim() === '/say') {
      send(chatId, groups.length
        ? 'Чаты бота:\n' + groups.map(function (id, i) { return (i + 1) + '. ' + (typeof chats[id] === 'string' ? escapeHtml(chats[id]) : 'чат ' + id); }).join('\n') +
          '\n\n/say текст — написать во все\n/say 2 текст — только в чат №2'
        : 'Бот пока не подключён ни к одному групповому чату (там нужно написать /start).');
      return;
    }
    let rest = text.replace(/^\/say(@\S+)?\s*/i, '');
    let targets = groups;
    const m = rest.match(/^(\d{1,2})\s+([\s\S]+)$/);
    if (m && groups[Number(m[1]) - 1]) { targets = [groups[Number(m[1]) - 1]]; rest = m[2]; }
    if (!rest.trim()) { send(chatId, 'Напиши так: /say текст'); return; }
    let okCount = 0;
    targets.forEach(function (id) { if (send(id, escapeHtml(rest)).ok) okCount++; });
    send(chatId, '✅ Отправлено в ' + okCount + ' из ' + targets.length + ' чат(ов).');
  } else if (cmd === '/stop') {
    withLock(function () {
      const chats = getJson('CHATS', {});
      delete chats[chatId];
      setJson('CHATS', chats);
    });
    send(chatId, 'Больше не присылаю сюда уведомления. Вернуть — /start');
  } else if (cmd === '/graph' || cmd === '/schedule') {
    // Данные станции — только тебе в личке, в чате друзей их нет
    send(chatId, renderSchedule(msg.chat.type === 'private' && chatId === PROPS.getProperty('OWNER')) + wisdom());
  } else if (!cmd && NO_LIGHT_RE.test(text) && text.indexOf('?') < 0 && !getJson('POWER', null)) {
    send(chatId, noLightReply(), msg.message_id);
  } else if (!cmd && WHEN_RE.test(text)) {
    send(chatId, whenReport(), msg.message_id);
  } else if (cmd === '/svet' || cmd === '/light' || (!cmd && LIGHT_RE.test(text))) {
    const mine = msg.chat.type === 'private' && chatId === PROPS.getProperty('OWNER');
    const bl = mine ? bluettiLine() : '';
    send(chatId, lightReport(false) + (bl ? '\n' + bl : ''), cmd ? null : msg.message_id);
  } else if (!cmd && msg.chat.type !== 'private' && addressedToBot(msg, text)) {
    send(chatId, pick(OFFTOPIC_PHRASES), msg.message_id);
  }
}

function handleSchedule(body) {
  if (!body.ok) {
    withLock(function () {
      const sched = getJson('SCHEDULE', null);
      if (sched) { sched.last_error = body.error; sched.last_error_at = new Date().toISOString(); setJson('SCHEDULE', sched); }
    });
    return;
  }
  handleRegime(body.regime || '', body.notice || '');
  if (body.outage) handleOutage(body.outage);
  let changes = [];
  withLock(function () {
    let old = getJson('SCHEDULE', null);
    // Сменилась группа — начинаем с чистого листа, без рассылки «Изменился график».
    // Если раньше группа уже была известна, это ДТЭК перевёл линию — сообщим об этом.
    const newLine = body.line || CONFIG.LINE || 1;
    // Поменяли линию в настройках — молча начинаем заново
    if (old && old.line && old.line !== newLine) old = null;
    const oldDays = freshDays(old);
    const newDays = body.days || {};
    if (old) {
      Object.keys(newDays).sort().forEach(function (d) {
        if (!(d in oldDays)) changes.push(['🆕 Появился график', d, newDays[d]]);
        else if (oldDays[d] !== newDays[d]) changes.push(['🔄 Изменился график', d, newDays[d]]);
      });
    }
    setJson('SCHEDULE', {
      days: Object.keys(newDays).length ? newDays : oldDays,
      update: body.update,
      fetched_at: body.fetched_at,
      group: body.group || CONFIG.GROUP,
      line: body.line || CONFIG.LINE || 1,
    });
  });
  if (changes.length) {
    broadcast(changes.map(function (c) {
      return c[0] + '\n' + renderDay(c[1], c[2]);
    }).join('\n\n') + wisdom());
  }
}

// Экстренные/аварийные отключения: ДТЭК пишет об этом в объявлении на сайте.
// Сообщаем, когда они начались и когда снова действуют обычные графики.
// Смену режима принимаем после двух проверок подряд — чтобы не было ложных тревог.
function handleRegime(regime, notice) {
  if (!regime) return;
  let msg = null;
  withLock(function () {
    const st = getJson('REGIME', { cur: null, pending: null, count: 0 });
    if (regime === st.cur) { st.pending = null; st.count = 0; setJson('REGIME', st); return; }
    if (st.pending === regime) st.count++; else { st.pending = regime; st.count = 1; }
    if (st.count >= 2 || st.cur === null) {
      const was = st.cur;
      st.cur = regime; st.pending = null; st.count = 0; st.notice = notice; st.since = new Date().toISOString();
      if (regime === 'emergency') msg = '🚨 <b>ДТЭК (' + (CONFIG.CITY || 'Одесса') + '): действуют экстренные/аварийные отключения</b>\nГрафики сейчас могут не соблюдаться — свет могут выключить в любой момент.';
      else if (was === 'emergency') msg = '✅ <b>Экстренные отключения закончились</b>\nСнова действуют графики.';
      if (msg && notice) msg += '\n\n<i>' + notice.replace(/[<>&]/g, '').slice(0, 500) + '</i>';
    }
    setJson('REGIME', st);
  });
  if (msg) broadcast(msg);
}

// Отключение по адресу (экстренное/аварийное): берём из плашки на сайте ДТЭК после ввода адреса.
// Плановые отключения по графику здесь не дублируем — о них и так есть график и напоминание.
function isScheduledReason(r) { return /стабіліз|графік|гпв|погодин/i.test(r || ''); }

function handleOutage(o) {
  if (typeof o.active !== 'boolean') return;          // адрес не прочитался — ничего не меняем
  const on = o.active && !isScheduledReason(o.reason);
  let msg = null;
  withLock(function () {
    const st = getJson('OUTAGE', { cur: false, pending: null, count: 0 });
    if (on === st.cur) {
      st.pending = null; st.count = 0;
      if (on && o.until && st.until && o.until !== st.until) {
        msg = '🕒 <b>ДТЭК сдвинул время восстановления</b>: до ' + o.until + ' (было до ' + st.until + ')';
      }
      if (on) Object.assign(st, { reason: o.reason, start: o.start, until: o.until });
      setJson('OUTAGE', st);
      return;
    }
    if (st.pending === on) st.count++; else { st.pending = on; st.count = 1; }
    if (st.count >= 2) {
      st.cur = on; st.pending = null; st.count = 0;
      if (on) {
        Object.assign(st, { reason: o.reason, start: o.start, until: o.until });
        msg = '🚨 <b>Отключение света по нашему адресу</b>' +
          (o.reason ? '\nПричина: ' + o.reason : '') +
          (o.start ? '\nНачало: ' + o.start : '') +
          (o.until ? '\n🔧 Восстановят: до ' + o.until : '\n🔧 Время восстановления ДТЭК пока не указал');
      } else {
        msg = '✅ <b>Отключение по адресу закончилось</b> (по данным ДТЭК)';
        st.reason = st.start = st.until = '';
      }
    }
    setJson('OUTAGE', st);
  });
  if (msg) broadcast(msg);
}

function outageBanner() {
  const st = getJson('OUTAGE', null);
  if (!st || !st.cur) return '';
  return '🚨 <b>Отключение по адресу</b>' + (st.reason ? ': ' + st.reason : '') + (st.until ? '\n🔧 Восстановят: до ' + st.until : '');
}

function regimeBanner() {
  const st = getJson('REGIME', null);
  return st && st.cur === 'emergency' ? '🚨 <b>Сейчас действуют экстренные отключения — графики могут не соблюдаться</b>' : '';
}

function setPower(on) {
  let old = null;
  const changed = withLock(function () {
    old = getJson('POWER', null);
    if (old && old.on === on) return false;
    setJson('POWER', { on: on, since: new Date().toISOString() });
    return true;
  });
  if (!changed || !old) return; // первое определение — просто запоминаем, без рассылки
  const now = new Date();
  let was = '';
  if (old) was = (on ? ' (не было ' : ' (был ') + fmtDuration(now - new Date(old.since)) + ')';
  let text;
  if (on) {
    text = '💡 <b>Свет появился</b> в ' + fmt(now, 'HH:mm') + was;
    const sch = scheduleNow();
    if (sch.nextOff) text += '\n📋 Следующее отключение по графику ' + sch.nextOff + '.';
  } else {
    text = '🌑 <b>Свет пропал</b> в ' + fmt(now, 'HH:mm') + was + '\n\n' + lightReport(true);
    const days = freshDays(getJson('SCHEDULE', null));
    const t = todayIso();
    if (days[t]) text += '\n\n' + renderDay(t, days[t]);
  }
  broadcast(text);
}

// ---------------------------------------------------------------- запускать вручную
/** Запусти один раз после публикации веб-приложения: подключает бота к скрипту. */
function setWebhook() {
  const url = CONFIG.WEBAPP_URL + '?key=' + encodeURIComponent(CONFIG.SECRET);
  const r = tg('setWebhook', { url: url, allowed_updates: ['message'], drop_pending_updates: true, max_connections: 5 });
  console.log(JSON.stringify(r));
  console.log(JSON.stringify(tg('getMe', {})));
}

/** Показать, что Telegram думает о подключении (ошибки и т.п.). */
function checkWebhook() {
  console.log(JSON.stringify(tg('getWebhookInfo', {}), null, 2));
}

/** Раз в CHECK_MINUTES просит GitHub проверить сайт ДТЭК (расписание GitHub ненадёжное). */
function kickGithub() {
  if (!CONFIG.GH_TOKEN) return;
  const r = UrlFetchApp.fetch('https://api.github.com/repos/' + CONFIG.GH_REPO + '/actions/workflows/scrape.yml/dispatches', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + CONFIG.GH_TOKEN, Accept: 'application/vnd.github+json' },
    payload: JSON.stringify({ ref: 'main' }),
    muteHttpExceptions: true,
  });
  if (r.getResponseCode() !== 204) console.warn('GitHub: ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 300));
  return r.getResponseCode();
}

/** Запусти один раз после того, как вписал GH_TOKEN: включает проверку ДТЭК по таймеру Google. */
function setupGithubTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    if (tr.getHandlerFunction() === 'kickGithub') ScriptApp.deleteTrigger(tr);
  });
  const code = kickGithub();
  console.log(code === 204 ? 'GitHub принял команду — проверка запущена' : 'GitHub ответил ' + code + ' — проверь GH_TOKEN');
  ScriptApp.newTrigger('kickGithub').timeBased().everyMinutes(CONFIG.CHECK_MINUTES).create();
  console.log('Таймер: каждые ' + CONFIG.CHECK_MINUTES + ' мин');
}

const SAD_PHRASES = [
  'Свет ушёл. Обещал вернуться 🥲',
  'Холодильник плачет, роутер молчит, мы держимся 🕯',
  'Минута молчания по Wi-Fi 📵',
  'Тьма пришла. Ровно по графику, хоть кто-то пунктуальный 🌚',
  'Включаем режим «пещерный человек» 🦴🔥',
  'Кот в каске пошёл чинить, но его не пустили 🐱⛑',
  'Самое время вспомнить, что у книги не садится батарея 📖',
  'Пора доставать свечи и душевные разговоры 🕯',
  'Темнота — друг молодёжи, но не холодильника 🧊',
  'Повербанки, на позиции! 🔋',
  'Кто последний — выключите свет... а, уже 😶',
  'Ещё пара таких графиков — и мы станем совами 🦉',
  'Чайник грустит. Мы тоже ☕️',
  'Отличный повод выйти на улицу. Там хотя бы фонари... ой, нет 🌑',
];

function sadPhrase() {
  return SAD_PHRASES[Math.floor(Math.random() * SAD_PHRASES.length)];
}

/** Вызывается таймером раз в минуту: за REMIND_MINUTES до отключения по графику пишет во все чаты. */
function remindBeforeOff() {
  const ahead = CONFIG.REMIND_MINUTES || 0;
  if (!ahead) return;
  const sched = getJson('SCHEDULE', null);
  if (!sched) return;
  const days = freshDays(sched), t = todayIso();
  if (!days[t]) return;
  let s = days[t];
  const tm = Object.keys(days).filter(function (d) { return d > t; })[0];
  if (tm) s += days[tm];
  const n = new Date(), nowMin = Number(fmt(n, 'H')) * 60 + Number(fmt(n, 'm'));
  if (CONFIG.SAD_MESSAGES) announceOffStart(s, t, tm, nowMin);
  for (let k = 0; k < s.length; k++) {
    if (s[k] !== '0' || (k > 0 && s[k - 1] === '0')) continue;   // только начало отключения
    const left = k * 30 - nowMin;
    if (left <= 0 || left > ahead) continue;
    const key = (k >= 48 ? tm : t) + '@' + slotTime(k % 48);
    const done = getJson('REMINDED', []);
    if (done.indexOf(key) >= 0) return;
    let e = k;
    while (e < s.length && s[e] === '0') e++;
    done.push(key);
    setJson('REMINDED', done.slice(-20));
    broadcast('⏰ <b>Через ' + left + ' мин отключение света</b> (в ' + slotTime(k % 48) + ')\n' +
      '🔴 ' + slotTime(k % 48) + '–' + slotTime(e % 48 || (e ? 48 : 0)) + ', без света ' + fmtDuration((e - k) * 30 * 60000));
    return;
  }
}

// В момент начала отключения по графику (в первые 3 минуты): «Свет выключили» + грустная фраза
function announceOffStart(s, t, tm, nowMin) {
  for (let k = 0; k < 48; k++) {
    if (s[k] !== '0' || (k > 0 && s[k - 1] === '0')) continue;
    const since = nowMin - k * 30;
    if (since < 0 || since > 3) continue;
    const key = 'off ' + t + '@' + slotTime(k);
    const done = getJson('REMINDED', []);
    if (done.indexOf(key) >= 0) return;
    let e = k;
    while (e < s.length && s[e] === '0') e++;
    done.push(key);
    setJson('REMINDED', done.slice(-20));
    broadcast('🌑 <b>Свет выключили по графику</b>\nДадут ' + (e >= 48 ? 'завтра в ' : 'в ') + slotTime(e % 48) +
      ' (через ' + fmtDuration((e * 30 - nowMin) * 60000) + ')\n\n<i>' + sadPhrase() + '</i>');
    return;
  }
}

/** Запусти один раз: включает напоминания за 10 минут до отключения. */
function setupReminders() {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    if (tr.getHandlerFunction() === 'remindBeforeOff') ScriptApp.deleteTrigger(tr);
  });
  ScriptApp.newTrigger('remindBeforeOff').timeBased().everyMinutes(1).create();
  console.log('Напоминания включены: за ' + CONFIG.REMIND_MINUTES + ' мин до отключения');
}

/** Тест: делает вид, что свет пропал/появился. */
function testPowerOff() { setPower(false); }
function testPowerOn() { setPower(true); }
