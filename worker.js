import { STYLES } from './render.js';
import { renderCardPng, renderBannerPng } from './assets.js';

/**
 * QUẢN GIA HÀI HƯỚC: bot Telegram quản lý nhóm, giải trí và nhắc thời tiết.
 * Chạy trên Cloudflare Workers, một file duy nhất.
 *
 * Bindings: BOT_KV (KV namespace), BOT_DB (D1 database bot-quan-ly).
 * Secrets: BOT_TOKEN, WEBHOOK_SECRET, OWNER_IDS (tùy chọn, nhiều ID cách nhau bằng dấu phẩy).
 * Variables: BOT_USERNAME, DEFAULT_CITY (tùy chọn), TIMEZONE (tùy chọn).
 */

const TG_API = 'https://api.telegram.org';
const GEO_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

const FALLBACK_CITY = 'Hải Phòng';
const FALLBACK_TZ = 'Asia/Ho_Chi_Minh';
const SPAM_WINDOW_SEC = 10;
const SPAM_LIMIT = 7;
const WARN_LIMIT = 3;

/* Phiên bản bot. Mỗi lần sửa đổi phải tăng số này và ghi vào CHANGELOG.md. */
const BOT_VERSION = '2.14.0';
const BOT_VERSION_NOTE = 'Captcha cũng nhận sự kiện chat_member (vào nhóm bằng link), không trùng lặp';
const AUTO_MUTE_SEC = 3600;
const AFK_TTL_SEC = 7 * 24 * 3600;
const COLD_THRESHOLD = 20;
const HOT_THRESHOLD = 33;
const MAX_GROUPS_PER_RUN = 40;

const CRON_SLOTS = {
  '0 0 * * *': 'morning',
  '0 5 * * *': 'noon',
  '0 12 * * *': 'evening',
};

const RAIN_CODES = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);
const THUNDER_CODES = new Set([95, 96, 99]);
const LINK_RE = /(https?:\/\/|www\.|t\.me\/|telegram\.me\/|\b[a-z0-9-]+\.(com|net|org|xyz|top|click|info|vip|live|site|online|shop|bet|io|me|vn|cc|ru)\b)/i;

/* ======================================================================
 * TIỆN ÍCH CHUNG
 * ====================================================================== */

const nowSec = () => Math.floor(Date.now() / 1000);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

function plain(body, status = 200) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

/** So sánh chuỗi theo thời gian hằng số, tránh timing attack. */
function safeEqual(a = '', b = '') {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Escape để đưa nội dung người dùng vào parse_mode HTML an toàn. */
function escapeHtml(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Bỏ thẻ HTML, dùng khi Telegram không parse được HTML. */
function stripHtml(html = '') {
  return String(html)
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

/** Bỏ dấu tiếng Việt và viết thường để so khớp lệnh, từ khóa, tên thành phố. */
function foldVi(text = '') {
  return String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

function cityKey(city) {
  return foldVi(city).replace(/\s+/g, ' ');
}

function displayName(user = {}) {
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  return full || user.username || String(user.id ?? '???');
}

function mentionById(id, name) {
  return `<a href="tg://user?id=${Number(id)}">${escapeHtml(name)}</a>`;
}

function mention(user = {}) {
  return mentionById(user.id, displayName(user));
}

/** "/warn@Bot lý do" -> { cmd: 'warn', bot: 'Bot', args: 'lý do' } */
function parseCommand(text = '') {
  const match = String(text).match(/^\/([A-Za-z0-9_]{1,32})(?:@([A-Za-z0-9_]{3,64}))?(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  return {
    cmd: match[1].toLowerCase(),
    bot: match[2] || null,
    args: (match[3] || '').trim(),
  };
}

/** "10m" -> 600, "2h" -> 7200, "1d" -> 86400. Trả về null nếu sai định dạng. */
function parseDuration(token = '') {
  const m = token.trim().toLowerCase().match(/^(\d{1,4})(m|h|d)$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (n === 0) return null;
  const multiplier = { m: 60, h: 3600, d: 86400 }[m[2]];
  return Math.max(60, Math.min(n * multiplier, 366 * 86400));
}

function formatDuration(sec) {
  if (sec >= 86400) return `${Math.round(sec / 86400)} ngày`;
  if (sec >= 3600) return `${Math.round(sec / 3600)} giờ`;
  return `${Math.round(sec / 60)} phút`;
}

function threadExtra(msg) {
  return msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {};
}

function hashStr(s) {
  let h = 5381;
  for (const ch of s) h = ((h << 5) + h + ch.codePointAt(0)) >>> 0;
  return h;
}

function dailyKey(date) {
  return new Date(date.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

/* ======================================================================
 * TELEGRAM BOT API
 * ====================================================================== */

async function callTg(env, method, body = {}, attempt = 0) {
  if (!env.BOT_TOKEN) return { ok: false, description: 'Thiếu BOT_TOKEN' };
  try {
    const res = await fetch(`${TG_API}/bot${env.BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => ({ ok: false, description: 'Phản hồi không phải JSON' }));
    if (res.status === 429 && attempt === 0) {
      const waitSec = Math.min(2, Number(data?.parameters?.retry_after) || 1);
      await sleep(waitSec * 1000);
      return callTg(env, method, body, 1);
    }
    if (!data.ok) console.warn(`[tg] ${method}: ${data.description}`);
    return data;
  } catch (err) {
    console.error(`[tg] ${method} lỗi mạng:`, err);
  }
}

/** Dòng bản quyền ở cuối mọi tin nhắn của bot. Đổi ở đây nếu cần. */
const BOT_CREDIT = '© Admin: @myddrindzz';

function withCredit(text) {
  const t = String(text);
  if (t.includes(BOT_CREDIT)) return t;
  return `${t}\n\n<i>${BOT_CREDIT}</i>`;
}

/** Gửi tin HTML. Nếu Telegram không parse được HTML thì gửi lại dạng chữ thường. */
async function sendHtml(env, chatId, text, extra = {}) {
  const body = {
    chat_id: chatId,
    text: withCredit(text),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...extra,
  };
  const res = await callTg(env, 'sendMessage', body);
  if (!res.ok && /can't parse entities/i.test(res.description || '')) {
    return callTg(env, 'sendMessage', { ...body, text: stripHtml(body.text), parse_mode: undefined });
  }
  return res;
}

const say = (env, msg, text, extra = {}) =>
  sendHtml(env, msg.chat.id, text, { ...threadExtra(msg), ...extra });

const reply = (env, msg, text, extra = {}) =>
  sendHtml(env, msg.chat.id, text, {
    reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
    ...threadExtra(msg),
    ...extra,
  });

const deleteMsg = (env, chatId, messageId) =>
  callTg(env, 'deleteMessage', { chat_id: chatId, message_id: messageId });

const deleteMsgs = (env, chatId, ids) =>
  callTg(env, 'deleteMessages', { chat_id: chatId, message_ids: ids.slice(0, 100) });

/** Danh sách người quản lý bot. Đọc từ OWNER_IDS (nhiều ID, cách nhau bằng dấu phẩy) và OWNER_ID (cũ). */
function isOwner(env, userId) {
  if (userId == null) return false;
  const ids = [env.OWNER_ID, env.OWNER_IDS]
    .filter(Boolean)
    .join(',')
    .split(/[\s,]+/)
    .filter(Boolean);
  return ids.includes(String(userId));
}

/** Kiểm tra creator/administrator. Owner luôn được coi là admin. */
const ADMIN_CACHE = new Map();
const ADMIN_TTL_MS = 90000;

async function isAdmin(env, chatId, userId) {
  if (isOwner(env, userId)) return true;
  const key = `${chatId}:${userId}`;
  const hit = ADMIN_CACHE.get(key);
  if (hit && hit.exp > Date.now()) return hit.v;
  const res = await callTg(env, 'getChatMember', { chat_id: chatId, user_id: userId });
  const status = res.result?.status;
  const v = Boolean(res.ok && (status === 'creator' || status === 'administrator'));
  if (res.ok) {
    if (ADMIN_CACHE.size > 2000) ADMIN_CACHE.clear();
    ADMIN_CACHE.set(key, { v, exp: Date.now() + ADMIN_TTL_MS });
  }
  return v;
}

const MUTED_PERMS = {
  can_send_messages: false,
  can_send_audios: false,
  can_send_documents: false,
  can_send_photos: false,
  can_send_videos: false,
  can_send_video_notes: false,
  can_send_voice_notes: false,
  can_send_polls: false,
  can_send_other_messages: false,
  can_add_web_page_previews: false,
};

const FREE_PERMS = {
  can_send_messages: true,
  can_send_audios: true,
  can_send_documents: true,
  can_send_photos: true,
  can_send_videos: true,
  can_send_video_notes: true,
  can_send_voice_notes: true,
  can_send_polls: true,
  can_send_other_messages: true,
  can_add_web_page_previews: true,
  can_invite_users: true,
};

const tgOk = async (pending, action) => {
  const res = await pending;
  if (!res.ok) throw new Error(`${action}: ${res.description || 'Telegram từ chối'}`);
  return res;
};

const muteUser = (env, chatId, userId, untilDate) =>
  tgOk(
    callTg(env, 'restrictChatMember', {
      chat_id: chatId,
      user_id: userId,
      permissions: MUTED_PERMS,
      use_independent_chat_permissions: true,
      until_date: untilDate,
    }),
    'Câm'
  );

const unmuteUser = (env, chatId, userId) =>
  tgOk(
    callTg(env, 'restrictChatMember', {
      chat_id: chatId,
      user_id: userId,
      permissions: FREE_PERMS,
      use_independent_chat_permissions: true,
    }),
    'Gỡ câm'
  );

const banUser = (env, chatId, userId) =>
  tgOk(callTg(env, 'banChatMember', { chat_id: chatId, user_id: userId, revoke_messages: false }), 'Cấm/đuổi');

const unbanUser = (env, chatId, userId) =>
  tgOk(callTg(env, 'unbanChatMember', { chat_id: chatId, user_id: userId, only_if_banned: true }), 'Gỡ cấm');

const setLock = (env, chatId, locked) =>
  tgOk(
    callTg(env, 'setChatPermissions', {
      chat_id: chatId,
      permissions: locked ? MUTED_PERMS : FREE_PERMS,
      use_independent_chat_permissions: true,
    }),
    'Khóa/mở chat'
  );

const pinMsg = (env, chatId, messageId) =>
  tgOk(callTg(env, 'pinChatMessage', { chat_id: chatId, message_id: messageId, disable_notification: true }), 'Ghim');

const unpinMsg = (env, chatId, messageId) =>
  tgOk(callTg(env, 'unpinChatMessage', { chat_id: chatId, message_id: messageId }), 'Bỏ ghim');

const unpinAll = (env, chatId) =>
  tgOk(callTg(env, 'unpinAllChatMessages', { chat_id: chatId }), 'Bỏ ghim tất cả');

/**
 * Xác định người bị tác động theo thứ tự: reply > text_mention/@username > ID số.
 * Trả về { target: {id, name} | null, rest, error? }
 */
async function resolveTarget(env, msg, args = '') {
  let botNote = '';
  const replied = msg.reply_to_message;
  if (replied) {
    const from = replied.from;
    if (from && !from.is_bot) {
      await rememberUser(env, msg.chat.id, from);
      return { target: { id: from.id, name: displayName(from) }, rest: args };
    }
    if (from?.is_bot) {
      botNote = 'Bạn đang reply <b>tin của bot</b>. Hãy reply đúng tin của người cần tác động nha!';
    } else {
      botNote = 'Mình không xác định được người gửi tin đó (có thể là kênh hoặc admin ẩn danh). Hãy dùng @tên hoặc ID nha!';
    }
  }

  const text = msg.text || '';
  const entity = (msg.entities || []).find(
    (e) => e.offset > 0 && (e.type === 'text_mention' || e.type === 'mention')
  );

  if (entity) {
    const rest = text.slice(entity.offset + entity.length).trim();
    if (entity.type === 'text_mention' && entity.user) {
      await rememberUser(env, msg.chat.id, entity.user);
      return { target: { id: entity.user.id, name: displayName(entity.user) }, rest };
    }
    const username = text.slice(entity.offset + 1, entity.offset + entity.length);
    const row = await findUserByUsername(env, msg.chat.id, username);
    if (row) return { target: { id: row.user_id, name: row.name }, rest };
    return {
      target: null,
      rest,
      error: `🔎 Mình chưa biết <b>@${escapeHtml(username)}</b>. Bot chỉ biết người đã nhắn hoặc vào nhóm sau khi bot được thêm. Cách chắc nhất: reply tin của họ, hoặc gõ @ rồi chọn tên trong danh sách gợi ý, hoặc dùng <code>/members</code> để lấy ID.`,
    };
  }

  const tokens = args.split(/\s+/).filter(Boolean);
  if (tokens[0] && /^\d{5,15}$/.test(tokens[0])) {
    return { target: { id: Number(tokens[0]), name: tokens[0] }, rest: tokens.slice(1).join(' ') };
  }

  return { target: null, rest: args, error: botNote ? `🎯 ${botNote}` : undefined };
}

/* ======================================================================
 * CƠ SỞ DỮ LIỆU (D1 và KV)
 * ====================================================================== */

/** Lưu người dùng vào danh sách của nhóm để @tên tra được ID về sau. */
async function rememberUser(env, chatId, user) {
  if (!user || user.is_bot) return;
  try {
    await env.BOT_DB.prepare(
      `INSERT INTO chat_stats (chat_id, user_id, name, username, messages, window_start, window_count, last_seen)
       VALUES (?1, ?2, ?3, ?4, 0, 0, 0, 0)
       ON CONFLICT(chat_id, user_id) DO UPDATE SET name = excluded.name, username = excluded.username`
    )
      .bind(chatId, user.id, displayName(user), user.username ?? null)
      .run();
  } catch (err) {
    console.error('[db] rememberUser lỗi:', err);
  }
}

async function ensureGroup(env, chat) {
  await env.BOT_DB.prepare(
    `INSERT OR IGNORE INTO groups_config (chat_id, title, updated_at) VALUES (?1, ?2, ?3)`
  )
    .bind(chat.id, chat.title || '', nowSec())
    .run();
}

async function getGroupConfig(env, chatId) {
  const row = await env.BOT_DB.prepare(`SELECT * FROM groups_config WHERE chat_id = ?1`)
    .bind(chatId)
    .first();
  return {
    chat_id: chatId,
    city: row?.city || env.DEFAULT_CITY || FALLBACK_CITY,
    reminders_on: row?.reminders_on === 1,
    anti_link: row?.anti_link === 1,
    anti_spam: row ? row.anti_spam === 1 : true,
    anti_badword: row?.anti_badword === 1,
    badwords: row?.badwords || '',
  };
}

const EDITABLE_GROUP_FIELDS = new Set([
  'city',
  'reminders_on',
  'anti_link',
  'anti_spam',
  'anti_badword',
  'badwords',
]);

async function updateGroupField(env, chatId, field, value) {
  if (!EDITABLE_GROUP_FIELDS.has(field)) throw new Error(`Cột không hợp lệ: ${field}`);
  await env.BOT_DB.prepare(
    `UPDATE groups_config SET ${field} = ?1, updated_at = ?2 WHERE chat_id = ?3`
  )
    .bind(value, nowSec(), chatId)
    .run();
}

/** Ghi nhận một tin nhắn, trả về số tin của người này trong cửa sổ chống spam. */
async function recordActivity(env, chatId, user, windowSec) {
  const t = nowSec();
  const row = await env.BOT_DB.prepare(
    `INSERT INTO chat_stats (chat_id, user_id, name, username, messages, window_start, window_count, last_seen)
     VALUES (?1, ?2, ?3, ?4, 1, ?5, 1, ?5)
     ON CONFLICT(chat_id, user_id) DO UPDATE SET
       name = excluded.name,
       username = excluded.username,
       messages = chat_stats.messages + 1,
       window_count = CASE WHEN ?5 - chat_stats.window_start > ?6 THEN 1 ELSE chat_stats.window_count + 1 END,
       window_start = CASE WHEN ?5 - chat_stats.window_start > ?6 THEN ?5 ELSE chat_stats.window_start END,
       last_seen = ?5
     RETURNING window_count, messages`
  )
    .bind(chatId, user.id, user.name || '', user.username ?? null, t, windowSec)
    .first();
  return { windowCount: row?.window_count ?? 0, total: row?.messages ?? 0 };
}

async function addWarn(env, chatId, userId, reason) {
  const row = await env.BOT_DB.prepare(
    `INSERT INTO warns (chat_id, user_id, count, last_reason, updated_at)
     VALUES (?1, ?2, 1, ?3, ?4)
     ON CONFLICT(chat_id, user_id) DO UPDATE SET
       count = warns.count + 1,
       last_reason = excluded.last_reason,
       updated_at = excluded.updated_at
     RETURNING count`
  )
    .bind(chatId, userId, reason, nowSec())
    .first();
  return row?.count ?? 1;
}

async function removeWarn(env, chatId, userId) {
  const row = await env.BOT_DB.prepare(
    `UPDATE warns SET count = CASE WHEN count > 0 THEN count - 1 ELSE 0 END, updated_at = ?3
     WHERE chat_id = ?1 AND user_id = ?2
     RETURNING count`
  )
    .bind(chatId, userId, nowSec())
    .first();
  return row?.count ?? 0;
}

async function resetWarns(env, chatId, userId) {
  await env.BOT_DB.prepare(
    `UPDATE warns SET count = 0, updated_at = ?3 WHERE chat_id = ?1 AND user_id = ?2`
  )
    .bind(chatId, userId, nowSec())
    .run();
}

async function logMod(env, chatId, userId, action, reason = '') {
  await env.BOT_DB.prepare(
    `INSERT INTO mod_logs (chat_id, user_id, action, reason, created_at) VALUES (?1, ?2, ?3, ?4, ?5)`
  )
    .bind(chatId, userId ?? null, action, String(reason).slice(0, 300), nowSec())
    .run();
}

async function getTopChat(env, chatId, limit = 10) {
  const { results } = await env.BOT_DB.prepare(
    `SELECT name, username, messages FROM chat_stats WHERE chat_id = ?1 ORDER BY messages DESC LIMIT ?2`
  )
    .bind(chatId, limit)
    .all();
  return results || [];
}

async function countActiveUsers(env, chatId, sinceSec) {
  const row = await env.BOT_DB.prepare(
    `SELECT COUNT(*) AS n FROM chat_stats WHERE chat_id = ?1 AND last_seen >= ?2`
  )
    .bind(chatId, nowSec() - sinceSec)
    .first();
  return row?.n ?? 0;
}

async function findUserByUsername(env, chatId, username) {
  return env.BOT_DB.prepare(
    `SELECT user_id, name FROM chat_stats WHERE chat_id = ?1 AND LOWER(username) = LOWER(?2) LIMIT 1`
  )
    .bind(chatId, String(username).replace(/^@/, ''))
    .first();
}

async function listReminderGroups(env, limit) {
  const { results } = await env.BOT_DB.prepare(
    `SELECT chat_id, city FROM groups_config WHERE reminders_on = 1 LIMIT ?1`
  )
    .bind(limit)
    .all();
  return results || [];
}

/* ======================================================================
 * THỜI TIẾT (Open-Meteo, không cần API key)
 * ====================================================================== */

/** Mã thời tiết WMO -> [mô tả, icon] */
const CODE_TEXT = {
  0: ['Trời quang', '☀️'],
  1: ['Ít mây', '🌤️'],
  2: ['Có mây rải rác', '⛅'],
  3: ['Nhiều mây', '☁️'],
  45: ['Sương mù', '🌫️'],
  48: ['Sương mù đóng băng', '🌫️'],
  51: ['Mưa phùn nhẹ', '🌦️'],
  53: ['Mưa phùn', '🌦️'],
  55: ['Mưa phùn dày', '🌧️'],
  56: ['Mưa phùn lạnh', '🌧️'],
  57: ['Mưa phùn lạnh dày', '🌧️'],
  61: ['Mưa nhẹ', '🌦️'],
  63: ['Mưa vừa', '🌧️'],
  65: ['Mưa to', '🌧️'],
  66: ['Mưa đá nhẹ', '🌧️'],
  67: ['Mưa đá to', '🌧️'],
  71: ['Tuyết nhẹ', '🌨️'],
  73: ['Tuyết vừa', '🌨️'],
  75: ['Tuyết dày', '🌨️'],
  77: ['Hạt tuyết', '🌨️'],
  80: ['Mưa rào nhẹ', '🌦️'],
  81: ['Mưa rào', '🌧️'],
  82: ['Mưa rào dữ dội', '⛈️'],
  85: ['Tuyết rào nhẹ', '🌨️'],
  86: ['Tuyết rào dày', '🌨️'],
  95: ['Dông', '⛈️'],
  96: ['Dông kèm mưa đá', '⛈️'],
  99: ['Dông mạnh kèm mưa đá', '⛈️'],
};

function describeWeather(code) {
  return CODE_TEXT[code] ?? ['Không rõ', '🌡️'];
}

/** Kho câu thoại theo buổi và theo điều kiện thời tiết. */
const PHRASES = {
  morning: [
    '🌅 Chào buổi sáng cả nhà, ngày mới năng lượng nha!',
    '☕ Sáng rồi đó, ai chưa uống cà phê thì đi liền nha!',
    '🌞 Dậy đi các bạn, trời sáng bạch rồi kìa!',
    '🥐 Sáng nay ăn gì chưa? Có sức mới chiến được cả ngày!',
    '🐓 Gà gáy rồi, cả nhà vươn vai đón ngày mới nào!',
  ],
  noon: [
    '🍱 Trưa rồi, ăn cơm chưa mấy bạn?',
    '😴 Trưa nay nghỉ xíu cho khỏe nha, đừng cày quá sức!',
    '🥗 Đến giờ ăn trưa rồi, đừng bỏ bữa nha cả nhà!',
    '🕛 Giữa trưa nắng gắt, đi đâu nhớ che chắn nha!',
  ],
  evening: [
    '🌇 Chiều tối rồi, nhớ nghỉ ngơi chút nha!',
    '🌙 Tối rồi, ai chưa ăn tối thì lo đi nha!',
    '🌃 Buổi tối vui vẻ nha cả nhà, nhớ ngủ sớm chút!',
    '🍲 Tối nay ăn gì ta, bày ý kiến đi nào!',
  ],
  cold: [
    '🧊 Nay lạnh teo luôn, mặc ấm vào nha cả nhà!',
    '🧣 Gió se se lạnh, khoác áo ấm vào kẻo cảm nha!',
    '🥶 Trời trở lạnh rồi đó, ly trà gừng nóng là hết ý!',
    '🧥 Lạnh căm căm thế này, ai chưa có áo khoác thì lấy ra đi!',
    '❄️ Đông về rồi, uống gì nóng nóng cho ấm bụng nha!',
    '🫖 Lạnh quá, ai rủ nhau ăn lẩu cho ấm không?',
    '🧦 Đi ngủ nhớ đắp chăn, đừng để lạnh chân nha!',
  ],
  hot: [
    '☀️ Nắng cháy máy, nhớ uống nước và bôi kem chống nắng!',
    '🥵 Nóng như lò bánh mì, đi đâu nhớ đội nón nha!',
    '🍧 Nóng ghê, ai còn chưa ăn kem thì đi thôi!',
    '🧴 Nắng gắt quá, kem chống nắng hôm nay là bắt buộc nha!',
    '💦 Nước lọc là bạn thân nhất hôm nay đó, uống đều nha!',
    '🌞 Nóng như đang nướng, tránh nắng 11h đến 15h giùm nha!',
    '🛵 Đi xe máy mà nắng thế này thì nhớ che chắn kỹ nha!',
  ],
  rain: [
    '🌧️ Ngoài trời đang mưa, ra đường nhớ mang áo mưa kẻo thành súp!',
    '☔ Mưa rồi đó nha, đi đường cẩn thận, lái xe chậm thôi!',
    '🌦️ Mưa lất phất, nhớ mang ô hoặc áo mưa nha!',
    '🌂 Trời mưa thế này, ở nhà đọc truyện là hợp lý nhất!',
    '🐸 Mưa rồi, ếch ngoài kia đang hát đó, mình cũng nên mang áo mưa!',
    '🧺 Mưa rồi, nhớ thu quần áo phơi ngoài sân nha!',
  ],
  thunder: [
    '⚡ Có sấm chớp đó, ở trong nhà cho an toàn nha!',
    '🌩️ Sấm nổ đùng đùng rồi, rút bớt phích cắm thiết bị điện đi nha!',
    '⛈️ Dông to rồi, tránh xa cây cao và cột điện nha!',
  ],
  mild: [
    '🌤️ Thời tiết dễ chịu ghê, ra ngoài đi dạo là hợp lý nhất!',
    '😌 Mát mẻ thế này, rủ nhau cà phê đi!',
    '🍃 Trời đẹp quá, hôm nay làm gì cũng thấy vui!',
    '🌈 Thời tiết ngon thế này mà ngồi nhà là phí lắm nha!',
    '🎵 Trời dễ thương, bật nhạc rồi đi chơi nào!',
  ],
  humid: [
    '💧 Ẩm ướt như ly nước đá đọng sương, mặc đồ thoáng chút nha!',
    '🫠 Độ ẩm cao quá, mồ hôi chảy như mưa, lau mặt đi nha!',
  ],
  windy: [
    '🌬️ Gió to ghê, giữ mũ nón và đồ đạc cẩn thận nha!',
    '🪁 Gió lớn thế này, thả diều là đẹp nhất luôn!',
  ],
};

async function geocodeCity(env, city) {
  const cleaned = String(city || '').trim().slice(0, 60) || env.DEFAULT_CITY || FALLBACK_CITY;
  const key = `geo:${cityKey(cleaned)}`;

  const cached = await env.BOT_KV.get(key, 'json');
  if (cached) return cached;

  const candidates = [...new Set([cleaned, foldVi(cleaned)])];
  for (const name of candidates) {
    try {
      const res = await fetch(`${GEO_URL}?name=${encodeURIComponent(name)}&count=1&language=vi&format=json`, {
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const hit = data?.results?.[0];
      if (hit) {
        const loc = {
          name: hit.name,
          region: hit.admin1 || hit.country || '',
          lat: hit.latitude,
          lon: hit.longitude,
        };
        await env.BOT_KV.put(key, JSON.stringify(loc));
        return loc;
      }
    } catch (err) {
      console.error('[weather] geocode lỗi:', err);
    }
  }
  return null;
}

async function fetchForecast(loc) {
  const params = new URLSearchParams({
    latitude: String(loc.lat),
    longitude: String(loc.lon),
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m',
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    timezone: FALLBACK_TZ,
    forecast_days: '1',
  });
  const res = await fetch(`${FORECAST_URL}?${params.toString()}`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);

  const data = await res.json();
  const c = data.current || {};
  const d = data.daily || {};
  return {
    temp: Math.round(c.temperature_2m),
    feels: Math.round(c.apparent_temperature),
    humidity: Math.round(c.relative_humidity_2m ?? 0),
    precip: c.precipitation ?? 0,
    code: c.weather_code ?? 0,
    wind: Math.round(c.wind_speed_10m ?? 0),
    max: Math.round(d.temperature_2m_max?.[0] ?? c.temperature_2m),
    min: Math.round(d.temperature_2m_min?.[0] ?? c.temperature_2m),
    rainChance: d.precipitation_probability_max?.[0] ?? null,
  };
}

async function getCityWeather(env, city) {
  const loc = await geocodeCity(env, city);
  if (!loc) return null;
  const w = await fetchForecast(loc);
  return { ...w, city: loc.name, region: loc.region };
}

function classifyWeather(w) {
  return {
    rainy: w.precip > 0 || RAIN_CODES.has(w.code),
    thunder: THUNDER_CODES.has(w.code),
    cold: w.temp < COLD_THRESHOLD,
    hot: w.temp > HOT_THRESHOLD,
    humid: w.humidity >= 85,
    windy: w.wind >= 25,
  };
}

/** Sinh câu thoại phù hợp với thời tiết hiện tại. */
function conditionLines(w) {
  const c = classifyWeather(w);
  const lines = [];
  if (c.thunder) lines.push(pick(PHRASES.thunder));
  else if (c.rainy) lines.push(pick(PHRASES.rain));
  if (c.cold) lines.push(pick(PHRASES.cold));
  if (c.hot) lines.push(pick(PHRASES.hot));
  if (c.humid && !c.rainy) lines.push(pick(PHRASES.humid));
  if (c.windy) lines.push(pick(PHRASES.windy));
  if (lines.length === 0) lines.push(pick(PHRASES.mild));
  return lines;
}

function weatherCard(w, label) {
  const [desc, icon] = describeWeather(w.code);
  const rain = w.rainChance != null ? ` · ☔ Khả năng mưa ${w.rainChance}%` : '';
  return [
    `${icon} <b>${escapeHtml(label)}</b>: ${escapeHtml(desc)}`,
    `🌡️ ${w.temp}°C (cảm giác ${w.feels}°C) · 💧 ${w.humidity}% · 🌬️ ${w.wind} km/h`,
    `📈 Cao nhất ${w.max}°C · 📉 Thấp nhất ${w.min}°C${rain}`,
  ].join('\n');
}

function outfitFor(temp) {
  if (temp < 20) return pick(['Áo khoác dày và khăn quàng cho ấm nha', 'Áo len, quần dài, đừng quên tất']);
  if (temp <= 27) return pick(['Áo dài tay mỏng là chuẩn bài', 'Áo khoác nhẹ là vừa đẹp']);
  if (temp <= 33) return pick(['Áo thun và nón lá, đi đâu cũng mát', 'Đồ cotton thoáng, nhớ mang nước theo']);
  return pick(['Đồ thoáng, kem chống nắng và nước lọc bên người', 'Nắng quá, đội nón rộng vành vào nha']);
}

function buildReminder(slot, city, w) {
  const greeting = pick(PHRASES[slot] || PHRASES.noon);
  if (!w) {
    return `<b>${greeting}</b>\n🗺️ Hôm nay chưa lấy được dữ liệu thời tiết, mọi người tự xem ngoài trời nha!`;
  }
  const [desc, icon] = describeWeather(w.code);
  return [
    `<b>${greeting}</b>`,
    `${icon} ${escapeHtml(city)}: ${w.temp}°C, ${escapeHtml(desc)}`,
    ...conditionLines(w),
  ].join('\n');
}

/** Gửi nhắc thời tiết cho mọi nhóm đã bật. Mỗi thành phố chỉ gọi API một lần mỗi lượt. */
async function sendScheduledReminders(env, slot) {
  const groups = await listReminderGroups(env, MAX_GROUPS_PER_RUN);
  const cache = new Map();

  await mapLimit(groups, 6, async (g) => {
    const city = g.city || env.DEFAULT_CITY || FALLBACK_CITY;
    const key = cityKey(city);

    if (!cache.has(key)) {
      try {
        cache.set(key, await getCityWeather(env, city));
      } catch (err) {
        console.error('[weather] lấy dữ liệu lỗi:', err);
        cache.set(key, null);
      }
    }

    const res = await sendHtml(env, g.chat_id, buildReminder(slot, city, cache.get(key)));

    if (!res.ok && /kicked|not found|forbidden|blocked/i.test(res.description || '')) {
      await updateGroupField(env, g.chat_id, 'reminders_on', 0);
    }
  });
}

/* ======================================================================
 * KIỂM DUYỆT (link, từ khóa, spam, cảnh cáo)
 * ====================================================================== */

function detectViolation(msg, cfg) {
  const text = msg.text || msg.caption || '';
  const folded = foldVi(text);

  if (cfg.anti_link) {
    const entities = msg.entities || msg.caption_entities || [];
    const hasLinkEntity = entities.some((e) => e.type === 'url' || e.type === 'text_link');
    if (hasLinkEntity || LINK_RE.test(text)) {
      return { type: 'link', reason: 'Gửi link không được phép' };
    }
  }

  if (cfg.anti_badword && cfg.badwords) {
    const words = cfg.badwords
      .split(',')
      .map((w) => foldVi(w.trim()))
      .filter(Boolean);
    const hit = words.some((w) => {
      const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(^|[^a-z0-9])${esc}($|[^a-z0-9])`).test(folded);
    });
    if (hit) {
      return { type: 'badword', reason: 'Dùng từ khóa bị cấm' };
    }
  }

  return null;
}

async function applyWarn(env, msg, user, reason = 'Không nêu lý do') {
  const chatId = msg.chat.id;
  const count = await addWarn(env, chatId, user.id, reason);
  await logMod(env, chatId, user.id, 'warn', reason);

  if (count >= WARN_LIMIT) {
    await muteUser(env, chatId, user.id, nowSec() + AUTO_MUTE_SEC);
    await resetWarns(env, chatId, user.id);
    await logMod(env, chatId, user.id, 'auto_mute', `Đủ ${WARN_LIMIT} cảnh cáo`);
    return say(
      env,
      msg,
      `🔇 ${mention(user)} đủ <b>${WARN_LIMIT}/${WARN_LIMIT}</b> cảnh cáo nên bị câm 1 tiếng. Ngoan nha! 🤐`
    );
  }

  return say(
    env,
    msg,
    `⚠️ ${mention(user)} nhận cảnh cáo <b>${count}/${WARN_LIMIT}</b>\n📝 Lý do: ${escapeHtml(reason)}`
  );
}

/** Admin được miễn kiểm duyệt, trừ khi bật /anti admin on. Chủ nhóm (OWNER_ID) luôn được miễn. */
async function isExempt(env, chatId, userId) {
  // Khi bật /anti admin on thì áp dụng cho tất cả, kể cả chủ nhóm và người quản lý bot.
  if ((await env.BOT_KV.get(`antiadmin:${chatId}`)) === '1') return false;
  if (isOwner(env, userId)) return true;
  return isAdmin(env, chatId, userId);
}

/** Trả về true nếu tin đã bị xử lý và bị xóa. */
async function moderate(env, msg, cfg, windowCount) {
  const user = msg.from;
  if (!user || user.is_bot) return false;

  const violation = detectViolation(msg, cfg);
  const spam = cfg.anti_spam && windowCount >= SPAM_LIMIT;
  if (!violation && !spam) return false;

  if (await isExempt(env, msg.chat.id, user.id)) return false;

  await deleteMsg(env, msg.chat.id, msg.message_id);

  if (violation) {
    await applyWarn(env, msg, user, violation.reason);
  } else if (windowCount === SPAM_LIMIT) {
    await applyWarn(env, msg, user, 'Spam tin nhắn quá nhanh');
  }
  return true;
}

/* ======================================================================
 * LỆNH: DANH SÁCH
 * ====================================================================== */

const ADMIN_COMMANDS = new Set([
  'warn', 'unwarn', 'mute', 'unmute', 'kick', 'ban', 'clean', 'lock', 'unlock',
  'pin', 'unpin', 'setwelcome', 'setrules', 'setcity', 'reminders', 'anti',
  'badwords', 'settings', 'promote', 'demote', 'tagall', 'verify', 'members', 'welcomecard', 'levelcard', 'botmode', 'captcha',
]);

const ADMIN_RIGHTS = {
  can_manage_chat: true,
  can_delete_messages: true,
  can_manage_video_chats: true,
  can_restrict_members: true,
  can_pin_messages: true,
  can_invite_users: true,
  can_change_info: false,
  can_promote_members: false,
};
const NO_RIGHTS = Object.fromEntries(Object.keys(ADMIN_RIGHTS).map((k) => [k, false]));


const FUN_COMMANDS = new Set([
  'roast', 'khen', 'ship', 'check', 'choose', 'taixiu', 'baucua', 'coinflip',
  'roll', '8ball', 'fortune', 'quote', 'topchat', 'vibe', 'mood',
]);

const UTILITY_COMMANDS = new Set([
  'id', 'afk', 'rules', 'weather', 'time', 'ping', 'help', 'start',
  'remind', 'birthday', 'poll', 'stats', 'noitu', 'card', 'duel', 'version', 'mail',
]);

const HELP_TEXT = `🤖 <b>QUẢN GIA HÀI HƯỚC</b>: gõ lệnh bắt đầu bằng /

🛡️ <b>Quản trị (chỉ admin)</b>
/warn [lý do] · cảnh cáo, đủ 3 lần tự câm 1 giờ
/unwarn · gỡ 1 cảnh cáo
/mute [10m|2h|1d] · câm người dùng
/unmute · gỡ câm
/kick · đuổi khỏi nhóm (vẫn vào lại được)
/ban · cấm vĩnh viễn
/clean [số] · dọn tin nhắn, hoặc reply để dọn từ tin đó
/lock · /unlock · khóa hoặc mở chat
/pin · /unpin · ghim hoặc bỏ ghim (reply tin nhắn)
/setwelcome [nội dung] · lời chào, dùng {name}
/setrules [nội dung] · đặt nội quy
/setcity [tỉnh/thành] · thành phố của nhóm
/reminders on|off · bật tắt nhắc thời tiết
/anti link|spam|badword on|off · bật tắt bộ lọc
/badwords [từ1, từ2] · danh sách từ cấm
/settings · xem cấu hình nhóm
/promote · thêm admin (chỉ chủ nhóm hoặc người quản lý bot)
/demote · gỡ admin (chỉ chủ nhóm hoặc người quản lý bot)
/tagall [nội dung] · tag mọi người đã nhắn gần đây
/members · danh sách thành viên bot biết kèm ID
/welcomecard on|off · chào mừng bằng thẻ có ảnh\n/levelcard on|off · thông báo lên cấp bằng ảnh\n/captcha on|off · thành viên mới xác minh bằng cách chọn biểu tượng\n/botmode admin|all · chỉ admin dùng lệnh hoặc mở cho mọi người
/anti admin on|off · kiểm duyệt cả admin
/verify on|off · người mới phải bấm đã đọc nội quy

🎉 <b>Giải trí</b>
/roast [@tên] · cà khịa nhẹ 🔥
/khen [@tên] · khen cho vui 💐
/ship Tên1 + Tên2 · đo độ hợp nhau 💘
/check [chủ đề] · máy đo ngẫu nhiên 🧪
/choose A | B | C · chọn giúp bạn 🎯
/taixiu [tài|xỉu] · tung xúc xắc 🎲
/baucua [bầu|cua|tôm|cá|gà|nai] · bầu cua 🦀
/coinflip · tung đồng xu 🪙
/roll [max] · quay số ngẫu nhiên 🎰
/8ball [câu hỏi] · quả cầu thần 🎱
/fortune · vận may hôm nay 🔮
/quote · câu nói hay 💬
/topchat · top nói nhiều nhất 🏆
/vibe · đo nhiệt độ nhóm 🌡️
/mood · đoán vibe kèm thời tiết 🧠

🧰 <b>Tiện ích</b>
/id [@tên | reply | ID] · xem ID chat và người dùng 🆔
/afk [lý do] · báo bận, bot trả lời hộ khi ai tag bạn 😴
/rules · xem nội quy 📜
/weather [tỉnh/thành] · thời tiết 🌤️
/time · giờ Việt Nam 🕒
/remind 18h30 nội dung · nhắc việc (hoặc /remind 30m nội dung)
/birthday 15/08 · lưu sinh nhật, bot chúc mừng đúng ngày
/poll Câu hỏi | A | B · tạo bình chọn
/stats · tin nhắn theo giờ hôm nay
/card [@tên | reply] · thẻ người chơi có ảnh
/version · xem phiên bản bot\n/mail new · tạo mail tạm (15 phút mới tạo lại được)\n/mail otp · xem mọi thư trong hộp và mã OTP
/duel @tên · thách đấu xúc xắc (/duel top xem bảng)
/noitu start|stop · trò nối từ, chơi bằng +cụm từ
/ping · kiểm tra độ trễ 🏓
/help · xem hướng dẫn này 📖`;

/* ======================================================================
 * LỆNH: QUẢN TRỊ
 * ====================================================================== */

async function requireTarget(env, msg, args, usage, opts = {}) {
  const { target, rest, error } = await resolveTarget(env, msg, args);
  if (!target) {
    await reply(env, msg, error || usage);
    return null;
  }
  if (!opts.allowAdmin && (await isAdmin(env, msg.chat.id, target.id))) {
    await reply(env, msg, '🛡️ Không thể áp dụng lệnh này với admin đâu nha!');
    return null;
  }
  return { user: { id: target.id, first_name: target.name }, rest };
}

async function handleAdmin(env, msg, cmd, args) {
  if (!ADMIN_COMMANDS.has(cmd)) return false;

  if (msg.chat.type === 'private') {
    await say(env, msg, '🔒 Lệnh quản trị chỉ dùng trong nhóm nha!');
    return true;
  }

  const anonAdmin = msg.sender_chat?.id === msg.chat.id;
  if (!anonAdmin && (!msg.from || !(await isAdmin(env, msg.chat.id, msg.from.id)))) {
    await reply(env, msg, '🚫 Bạn không phải admin nên không dùng được lệnh này đâu nha 😏');
    return true;
  }

  try {
    await runAdmin(env, msg, cmd, args);
  } catch (err) {
    console.error(`[admin] lỗi lệnh /${cmd}:`, err);
    await reply(env, msg, `💥 Lỗi: ${escapeHtml(err.message)}. Kiểm tra bot đã là admin và có đủ quyền chưa nha!`);
  }
  return true;
}

/** Lấy ID của chính bot (cache trong KV). */
async function getBotId(env) {
  const cached = await env.BOT_KV.get('bot:id');
  if (cached) return Number(cached);
  const res = await callTg(env, 'getMe', {});
  if (!res.ok || !res.result?.id) return null;
  await env.BOT_KV.put('bot:id', String(res.result.id));
  return res.result.id;
}

/**
 * Bot chỉ cấp được những quyền mà chính bot đang có.
 * Trả về { rights, missing } hoặc { error }.
 */
async function grantableRights(env, chatId) {
  const botId = await getBotId(env);
  if (!botId) return { error: 'Không lấy được thông tin của bot' };
  const res = await callTg(env, 'getChatMember', { chat_id: chatId, user_id: botId });
  const m = res.result || {};
  if (m.status !== 'administrator' && m.status !== 'creator') {
    return { error: 'Bot chưa là admin trong nhóm' };
  }
  if (m.status === 'administrator' && !m.can_promote_members) {
    return { error: 'Bot thiếu quyền "Thêm quản trị viên"' };
  }
  const rights = {};
  const missing = [];
  for (const [key, wanted] of Object.entries(ADMIN_RIGHTS)) {
    const has = m.status === 'creator' || Boolean(m[key]);
    rights[key] = Boolean(wanted) && has;
    if (wanted && !has) missing.push(key);
  }
  return { rights, missing };
}

async function runAdmin(env, msg, cmd, args) {
  const chatId = msg.chat.id;

  switch (cmd) {
    case 'warn': {
      const t = await requireTarget(env, msg, args, '🎯 Reply tin nhắn hoặc gắn @tên rồi gõ: /warn [lý do]');
      if (!t) return;
      return applyWarn(env, msg, t.user, t.rest || 'Không nêu lý do');
    }

    case 'unwarn': {
      const t = await requireTarget(env, msg, args, '🎯 Reply tin nhắn hoặc gắn @tên rồi gõ: /unwarn', { allowAdmin: true });
      if (!t) return;
      const left = await removeWarn(env, chatId, t.user.id);
      await logMod(env, chatId, t.user.id, 'unwarn', '');
      return say(env, msg, `♻️ Đã gỡ 1 cảnh cáo cho ${mention(t.user)}. Còn <b>${left}/${WARN_LIMIT}</b> 🌟`);
    }

    case 'mute': {
      const t = await requireTarget(env, msg, args, '🎯 Reply hoặc gắn @tên rồi gõ: /mute [10m|2h|1d]');
      if (!t) return;
      const sec = parseDuration(t.rest.split(/\s+/)[0] || '10m');
      if (!sec) {
        return reply(env, msg, '⏱️ Thời gian không hợp lệ. Ví dụ: <code>/mute 10m</code>, <code>/mute 2h</code>, <code>/mute 1d</code>');
      }
      await muteUser(env, chatId, t.user.id, nowSec() + sec);
      await logMod(env, chatId, t.user.id, 'mute', formatDuration(sec));
      return say(env, msg, `🔇 ${mention(t.user)} bị câm <b>${formatDuration(sec)}</b>. Hết giờ sẽ nói lại được nha 🤐`);
    }

    case 'unmute': {
      const t = await requireTarget(env, msg, args, '🎯 Reply hoặc gắn @tên rồi gõ: /unmute', { allowAdmin: true });
      if (!t) return;
      await unmuteUser(env, chatId, t.user.id);
      await logMod(env, chatId, t.user.id, 'unmute', '');
      return say(env, msg, `🔊 Đã gỡ câm cho ${mention(t.user)}. Nói đi nào! 🎤`);
    }

    case 'kick': {
      const t = await requireTarget(env, msg, args, '🎯 Reply hoặc gắn @tên rồi gõ: /kick [lý do]');
      if (!t) return;
      await banUser(env, chatId, t.user.id);
      await unbanUser(env, chatId, t.user.id);
      await logMod(env, chatId, t.user.id, 'kick', t.rest || '');
      return say(env, msg, `👢 Đã đuổi ${mention(t.user)} khỏi nhóm. Bye bye nha! 👋`);
    }

    case 'ban': {
      const t = await requireTarget(env, msg, args, '🎯 Reply hoặc gắn @tên rồi gõ: /ban [lý do]');
      if (!t) return;
      await banUser(env, chatId, t.user.id);
      await logMod(env, chatId, t.user.id, 'ban', t.rest || '');
      return say(env, msg, `🔨 Đã cấm vĩnh viễn ${mention(t.user)}. Hẹn không gặp lại! 🚷`);
    }

    case 'clean': {
      let ids = [];
      if (msg.reply_to_message) {
        const start = Math.max(msg.reply_to_message.message_id, msg.message_id - 99);
        for (let id = start; id <= msg.message_id; id++) ids.push(id);
      } else {
        const n = Math.min(Math.max(parseInt(args, 10) || 10, 1), 99);
        for (let id = msg.message_id; id >= msg.message_id - n && id > 0; id--) ids.push(id);
      }
      ids = ids.slice(0, 100);
      const res = await deleteMsgs(env, chatId, ids);
      if (!res.ok) {
        return reply(env, msg, '🧹 Mình chưa dọn được. Kiểm tra bot có quyền "Xóa tin nhắn" và tin không quá 48 giờ nha!');
      }
      return say(env, msg, `🧹 Đã gửi lệnh dọn <b>${ids.length}</b> tin nhắn. Tin quá 48 giờ sẽ được bỏ qua ✨`);
    }

    case 'lock':
      await setLock(env, chatId, true);
      return say(env, msg, '🔒 Nhóm đã KHÓA chat. Chỉ admin mới nói được nha!');

    case 'unlock':
      await setLock(env, chatId, false);
      return say(env, msg, '🔓 Nhóm đã MỞ chat. Mọi người tự do nói chuyện rồi 🎉');

    case 'pin': {
      if (!msg.reply_to_message) return reply(env, msg, '📌 Hãy reply tin nhắn cần ghim rồi gõ /pin nha!');
      await pinMsg(env, chatId, msg.reply_to_message.message_id);
      return say(env, msg, '📌 Đã ghim tin nhắn đó lên đầu nhóm!');
    }

    case 'unpin': {
      if (msg.reply_to_message) {
        await unpinMsg(env, chatId, msg.reply_to_message.message_id);
        return say(env, msg, '📍 Đã bỏ ghim tin nhắn đó.');
      }
      await unpinAll(env, chatId);
      return say(env, msg, '📍 Đã bỏ ghim toàn bộ tin nhắn.');
    }

    case 'setwelcome': {
      const key = `welcome:${chatId}`;
      if (!args) {
        const current = await env.BOT_KV.get(key);
        const shown = current === '__OFF__' ? 'Đang TẮT' : escapeHtml(current || '(mặc định)');
        return reply(env, msg, `👋 Lời chào hiện tại: ${shown}\n\nDùng: <code>/setwelcome Chào {name}! 🎉</code>\nHoặc <code>/setwelcome off</code> để tắt.`);
      }
      if (args.toLowerCase() === 'off') {
        await env.BOT_KV.put(key, '__OFF__');
        return reply(env, msg, '🔕 Đã tắt lời chào thành viên mới.');
      }
      await env.BOT_KV.put(key, args.slice(0, 1000));
      return reply(env, msg, '✅ Đã lưu lời chào mới! Dùng {name} để gắn tên thành viên mới.');
    }

    case 'setrules': {
      const key = `rules:${chatId}`;
      if (!args) {
        const current = await env.BOT_KV.get(key);
        return reply(env, msg, `📜 Nội quy hiện tại:\n${escapeHtml(current || '(chưa có)')}\n\nDùng: <code>/setrules [nội dung]</code>`);
      }
      await env.BOT_KV.put(key, args.slice(0, 3000));
      return reply(env, msg, '✅ Đã cập nhật nội quy nhóm! Mọi người gõ /rules để xem.');
    }

    case 'setcity': {
      if (!args) return reply(env, msg, '📍 Cú pháp: <code>/setcity Hà Nội</code>');
      const loc = await geocodeCity(env, args);
      if (!loc) return reply(env, msg, '🗺️ Mình không tìm thấy thành phố này. Thử tên khác nha!');
      await updateGroupField(env, chatId, 'city', loc.name);
      return reply(env, msg, `📍 Đã đặt thành phố nhóm là <b>${escapeHtml(loc.name)}</b>. Lệnh /weather và nhắc giờ sẽ dùng nó nha!`);
    }

    case 'reminders': {
      const v = args.toLowerCase();
      if (v !== 'on' && v !== 'off') {
        return reply(env, msg, '⏰ Cú pháp: <code>/reminders on</code> hoặc <code>/reminders off</code>');
      }
      await updateGroupField(env, chatId, 'reminders_on', v === 'on' ? 1 : 0);
      return reply(
        env,
        msg,
        v === 'on'
          ? '⏰ Đã BẬT nhắc thời tiết 3 lần mỗi ngày (7h, 12h, 19h)! 🌤️'
          : '🔕 Đã TẮT nhắc thời tiết. Muốn bật lại thì gõ /reminders on nha.'
      );
    }

    case 'anti': {
      if (!args.trim()) {
        const cfg = await getGroupConfig(env, chatId);
        const strict = (await env.BOT_KV.get(`antiadmin:${chatId}`)) === '1';
        const onOff = (f) => (f ? 'BẬT ✅' : 'TẮT ❌');
        return reply(
          env,
          msg,
          [
            '🛡️ <b>Trạng thái kiểm duyệt</b>',
            `🔗 Chống link: ${onOff(cfg.anti_link)}`,
            `🚫 Chống spam: ${onOff(cfg.anti_spam)}`,
            `🤬 Lọc từ khóa: ${onOff(cfg.anti_badword)}`,
            `👑 Áp dụng cho admin: ${onOff(strict)}`,
            '',
            'Bật tắt: <code>/anti link on</code>, <code>/anti spam off</code>, <code>/anti admin on</code>',
          ].join('\n')
        );
      }
      const [kind, state] = args.toLowerCase().split(/\s+/);
      if (kind === 'admin' && (state === 'on' || state === 'off')) {
        if (state === 'on') await env.BOT_KV.put(`antiadmin:${chatId}`, '1');
        else await env.BOT_KV.delete(`antiadmin:${chatId}`);
        return reply(
          env,
          msg,
          state === 'on'
            ? '👑 Đã BẬT kiểm duyệt cho tất cả, kể cả admin và chủ nhóm. Ai gửi link/spam cũng sẽ bị xử lý.'
            : '👑 Đã TẮT kiểm duyệt cho admin. Admin và người quản lý bot được miễn như cũ.'
        );
      }
      const columns = { link: 'anti_link', spam: 'anti_spam', badword: 'anti_badword' };
      if (!columns[kind] || (state !== 'on' && state !== 'off')) {
        return reply(env, msg, '🛡️ Cú pháp: <code>/anti link|spam|badword on|off</code>');
      }
      await updateGroupField(env, chatId, columns[kind], state === 'on' ? 1 : 0);
      return reply(env, msg, `🛡️ Chống ${kind} đã ${state === 'on' ? 'BẬT ✅' : 'TẮT ❌'}`);
    }

    case 'badwords': {
      if (!args) {
        const cfg = await getGroupConfig(env, chatId);
        return reply(env, msg, `🤬 Danh sách từ khóa: ${escapeHtml(cfg.badwords || '(trống)')}\n\nDùng: <code>/badwords từ1, từ2, từ3</code>`);
      }
      await updateGroupField(env, chatId, 'badwords', args.slice(0, 500));
      return reply(env, msg, '✅ Đã cập nhật danh sách từ khóa. Bật lọc bằng <code>/anti badword on</code> nha!');
    }

    case 'promote':
    case 'demote': {
      const creatorRes = await callTg(env, 'getChatMember', { chat_id: chatId, user_id: msg.from.id });
      const isCreator = creatorRes.result?.status === 'creator';
      if (!isCreator && !isOwner(env, msg.from.id)) {
        return reply(env, msg, '👑 Chỉ chủ nhóm hoặc người quản lý bot mới được thêm hoặc gỡ admin nha!');
      }
      // Không dùng requireTarget vì lệnh này phải nhận cả admin (để gỡ quyền)
      const { target, error } = await resolveTarget(env, msg, args);
      if (!target) {
        return reply(env, msg, error || '🎯 Reply hoặc gắn @tên rồi gõ: /promote hoặc /demote');
      }
      const promoting = cmd === 'promote';
      const granted = await grantableRights(env, chatId);
      if (granted.error) {
        return reply(
          env,
          msg,
          `💥 ${granted.error}. Vào Quản lý nhóm → Quản trị viên → chọn bot, bật "Thêm quản trị viên" rồi thử lại nha!`
        );
      }
      let missingNote = '';
      if (promoting && granted.missing.length) {
        missingNote = `\n⚠️ Bot không có quyền nên chưa cấp được: <i>${granted.missing.join(', ')}</i>. Bật thêm cho bot nếu cần.`;
      }
      await tgOk(
        callTg(env, 'promoteChatMember', {
          chat_id: chatId,
          user_id: target.id,
          ...(promoting ? granted.rights : NO_RIGHTS),
        }),
        promoting ? 'Thêm admin' : 'Gỡ admin'
      );
      await logMod(env, chatId, target.id, cmd, '');
      return say(
        env,
        msg,
        promoting
          ? `👑 Đã thêm ${mentionById(target.id, target.name)} làm admin!${missingNote}`
          : `🙇 Đã gỡ quyền admin của ${mentionById(target.id, target.name)}.`
      );
    }

    case 'tagall':
      return runTagall(env, msg, args);

    case 'members': {
      const { results } = await env.BOT_DB.prepare(
        `SELECT user_id, name, username FROM chat_stats WHERE chat_id = ?1 AND user_id > 0 ORDER BY last_seen DESC LIMIT 40`
      )
        .bind(chatId)
        .all();
      if (!results?.length) {
        return reply(env, msg, '📭 Bot chưa biết ai trong nhóm. Thành viên cần nhắn một tin, hoặc vào nhóm sau khi bot đã là admin.');
      }
      const lines = results.map(
        (r) => `• ${escapeHtml(r.name || 'Ẩn danh')}${r.username ? ` (@${escapeHtml(r.username)})` : ''} — <code>${r.user_id}</code>`
      );
      return reply(
        env,
        msg,
        `👥 <b>Thành viên bot đã biết (${results.length})</b>\nDùng ID để <code>/mute ID 10m</code>, <code>/kick ID</code>...\n${lines.join('\n')}`
      );
    }

    case 'verify': {
      const v = foldVi(args);
      if (v === 'on') {
        await env.BOT_KV.put(`verify:${chatId}`, '1');
        return say(env, msg, '✅ Đã BẬT xác nhận nội quy. Người mới phải bấm nút đã đọc nội quy mới được nói chuyện.');
      }
      if (v === 'off') {
        await env.BOT_KV.delete(`verify:${chatId}`);
        return say(env, msg, '❌ Đã TẮT xác nhận nội quy.');
      }
      const on = await verifyOn(env, chatId);
      return reply(env, msg, `🔐 Xác nhận nội quy: ${on ? 'BẬT ✅' : 'TẮT ❌'}\nDùng: <code>/verify on</code> hoặc <code>/verify off</code>`);
    }

    case 'welcomecard': {
      const v = foldVi(args);
      if (v === 'on') {
        await env.BOT_KV.put(`welcomecard:${chatId}`, '1');
        return say(env, msg, '🖼️ Đã BẬT thẻ chào mừng có ảnh đại diện cho thành viên mới.');
      }
      if (v === 'off') {
        await env.BOT_KV.delete(`welcomecard:${chatId}`);
        return say(env, msg, '🖼️ Đã TẮT thẻ chào mừng. Quay về tin chào thường.');
      }
      const on = await cardOn(env, chatId);
      return reply(env, msg, `🖼️ Thẻ chào mừng: ${on ? 'BẬT ✅' : 'TẮT ❌'}\nDùng: <code>/welcomecard on</code> hoặc <code>/welcomecard off</code>`);
    }

    case 'captcha': {
      const v = foldVi(args);
      if (v === 'on') {
        await env.BOT_KV.put(`captcha:${chatId}`, '1');
        return say(env, msg, '🔐 Đã BẬT captcha: thành viên mới phải chọn đúng biểu tượng trong chat riêng với bot mới được nhắn tin.');
      }
      if (v === 'off') {
        await env.BOT_KV.delete(`captcha:${chatId}`);
        return say(env, msg, '🔐 Đã TẮT captcha.');
      }
      const on = await captchaOn(env, chatId);
      return reply(env, msg, `🔐 Captcha: ${on ? 'BẬT ✅' : 'TẮT ❌'}\nDùng: <code>/captcha on</code> hoặc <code>/captcha off</code>`);
    }

    case 'levelcard': {
      const v = foldVi(args);
      if (v === 'on') {
        await env.BOT_KV.delete(`levelcard:${chatId}`);
        return say(env, msg, '🎉 Đã BẬT thông báo lên cấp bằng ảnh.');
      }
      if (v === 'off') {
        await env.BOT_KV.put(`levelcard:${chatId}`, '0');
        return say(env, msg, '🎉 Đã TẮT thông báo lên cấp.');
      }
      const on = (await env.BOT_KV.get(`levelcard:${chatId}`)) !== '0';
      return reply(env, msg, `🎉 Thông báo lên cấp: ${on ? 'BẬT ✅' : 'TẮT ❌'}\nDùng: <code>/levelcard on</code> hoặc <code>/levelcard off</code>`);
    }

    case 'botmode': {
      const v = foldVi(args);
      if (v === 'admin') {
        await env.BOT_KV.put(`botmode:${chatId}`, 'admin');
        return say(env, msg, '🔒 Đã KHÓA bot: chỉ admin dùng được lệnh. Gõ <code>/botmode all</code> để mở lại.');
      }
      if (v === 'all') {
        await env.BOT_KV.delete(`botmode:${chatId}`);
        return say(env, msg, '🔓 Đã MỞ bot cho mọi người dùng lệnh.');
      }
      const mode = (await env.BOT_KV.get(`botmode:${chatId}`)) === 'admin' ? 'chỉ admin' : 'mọi người';
      return reply(env, msg, `🤖 Bot đang cho: <b>${mode}</b>\nDùng: <code>/botmode admin</code> hoặc <code>/botmode all</code>`);
    }

    case 'settings': {
      const cfg = await getGroupConfig(env, chatId);
      const welcome = await env.BOT_KV.get(`welcome:${chatId}`);
      const wordCount = cfg.badwords.split(',').filter((w) => w.trim()).length;
      const onOff = (flag) => (flag ? 'BẬT ✅' : 'TẮT ❌');
      return reply(
        env,
        msg,
        [
          '⚙️ <b>Cấu hình nhóm</b>',
          `📍 Thành phố: ${escapeHtml(cfg.city)}`,
          `⏰ Nhắc thời tiết: ${onOff(cfg.reminders_on)}`,
          `🔗 Chống link: ${onOff(cfg.anti_link)}`,
          `🚫 Chống spam: ${onOff(cfg.anti_spam)}`,
          `🤬 Lọc từ khóa: ${onOff(cfg.anti_badword)} (${wordCount} từ)`,
          `👋 Lời chào: ${welcome === '__OFF__' ? 'TẮT' : welcome ? 'Tùy chỉnh' : 'Mặc định'}`,
        ].join('\n')
      );
    }

    default:
      return;
  }
}

/* ======================================================================
 * LỆNH: GIẢI TRÍ
 * ====================================================================== */

const ROASTS = [
  '{name} hôm nay có vẻ đang ở chế độ offline, nạp năng lượng đi nha 🔋',
  '{name} nói chuyện cứ như luật sư, lúc nào cũng có lý do để cãi ⚖️😂',
  '{name} lười như mèo mùa đông, nhưng dễ thương nên bỏ qua 🐱',
  '{name} đi đâu cũng trễ hẹn nhưng luôn đến với nụ cười 🕰️',
  '{name} nấu ăn giỏi chưa? Hay chỉ giỏi gọi đồ ăn thôi 🛵🍜',
  '{name} ngủ dậy là hỏi ngay "ăn gì chưa", có dấu hiệu của người đói 🍚',
  '{name} cà khịa vậy thôi chứ thương bạn lắm nha 💞',
  '{name} ngồi im thì tưởng đang suy nghĩ triết học, hóa ra đang nhìn tường 🧱',
  '{name} nhắn tin kiểu "ok" mà làm người ta đoán cả buổi, bí ẩn ghê 🕵️',
  '{name} có khiếu hát hay, tiếc là chỉ hát trong nhà tắm thôi nha 🚿🎤',
];

const KHEN = [
  '{name} đẹp hơn cả hoa phượng tháng 5 🌺',
  '{name} thông minh tới mức Google phải xin học hỏi 🧠✨',
  '{name} duyên như nắng tháng 3, nhìn là thấy vui 🌞',
  '{name} là người bạn mà ai cũng muốn có, quá đỉnh 👑',
  '{name} nấu ăn ngon đến mức nghe tên đã thèm rồi 🍲',
  '{name} làm việc có trách nhiệm, đáng để vỗ tay 👏',
  '{name} cười lên là cả nhóm sáng bừng lên 😄',
  '{name} giỏi đến mức làm gì cũng ra dáng chuyên gia 🏆',
  '{name} là kiểu người nói một câu mà ấm cả ngày 💛',
  '{name} chất đến mức con mèo nhà bạn cũng phải khen 🐈‍⬛',
];

const EIGHT_BALL = [
  'Chắc chắn luôn! ✅',
  'Không đời nào 🙅',
  'Có vẻ là có 👍',
  'Hỏi lại sau nha, mình đang suy nghĩ 🔮',
  'Đừng mơ 😂',
  'Tôi thấy mờ quá, thử hỏi lại nha 🌫️',
  'Cứ làm đi, đừng do dự! 🚀',
  'Nên nghĩ lại đi nha 🤨',
  'Theo mình thì được đó ✨',
  'Khả năng cao là không 🙃',
  'Tin vào trực giác của bạn đi 💫',
  'Đi ngủ rồi tính tiếp nha 😴',
];

const FORTUNES = [
  'Hôm nay có chuyện vui đến từ người lạ 😄',
  'Tiền vào như nước, nhớ tiết kiệm chút nha 💸',
  'Có người đang nghĩ về bạn đó 💌',
  'Đi ngủ sớm hôm nay sẽ có may mắn bất ngờ 🌙',
  'Việc đang lo sẽ có lối ra nhanh hơn bạn nghĩ 🧭',
  'Ăn món gì đó ngon một chút là tâm trạng lên liền 🍜',
  'Hôm nay nên nói lời cảm ơn, sẽ được đáp lại gấp đôi 🙏',
  'Đừng chọn đường tắt, hôm nay đi đường thẳng là an toàn 🛣️',
  'Có tin nhắn quan trọng đang chờ bạn mở ra 📩',
  'Mặc đồ màu vàng hôm nay, sẽ được chú ý đó 💛',
];

const QUOTES = [
  'Đừng để hôm nay trôi qua mà chẳng có gì vui, dù chỉ là một tin nhắn hài hước.',
  'Người biết cười trước khó khăn là người đi xa hơn.',
  'Việc nhỏ làm đều đặn thường tốt hơn việc lớn làm một lần rồi bỏ.',
  'Ngủ đủ giấc là cách rẻ nhất để có một ngày đẹp.',
  'Nói tử tế một chút, nhóm sẽ dễ thương hơn nhiều.',
  'Chậm mà chắc, nhưng đừng quên đi nhanh khi cần.',
  'Uống nước đi bạn ơi, não cần nước hơn bạn nghĩ đấy 💧',
];

const MOOD_HYPE = [
  'Nhóm đang sôi nổi ghê, giữ năng lượng này nha 🔥',
  'Ai cũng đang vui, mình chúc cả nhóm một ngày thật tốt! 🎉',
  'Nói nhiều vậy là có chuyện hay đúng không? Kể ra đi! 🗣️',
];

const MOOD_CHILL = [
  'Nhóm đang nhẹ nhàng, ai kể chuyện gì vui đi nào ☕',
  'Không khí dễ chịu quá, mình thích kiểu này 😌',
];

const MOOD_TEASE = [
  'Nhóm im ru thế này, mọi người có sống không đó? 👀',
  'Ai hô một tiếng coi, không thì mình tưởng cả nhóm đi ngủ hết rồi 😂',
  'Yên ắng quá, chắc ai cũng đang lướt điện thoại đúng không? 📱',
];

const CHECK_VERDICT = {
  low: ['Kết luận: cần cải thiện thêm nha 😅', 'Kết luận: hơi thấp, nhưng có tiềm năng đó 🌱'],
  mid: ['Kết luận: tạm ổn, đi đường dài sẽ tốt hơn 🙂', 'Kết luận: trung bình khá, ai cũng có lúc như vậy 🤷'],
  high: ['Kết luận: khá ổn rồi, giữ phong độ nha 👍', 'Kết luận: đạt chuẩn luôn 😎'],
  max: ['Kết luận: MAX LEVEL, không ai qua mặt được 🏆', 'Kết luận: xuất sắc tuyệt đối, vỗ tay đi! 👏'],
};

const FACES = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];

const BAU_CUA = [
  { key: 'bau', emoji: '🎃', name: 'Bầu' },
  { key: 'cua', emoji: '🦀', name: 'Cua' },
  { key: 'tom', emoji: '🦐', name: 'Tôm' },
  { key: 'ca', emoji: '🐟', name: 'Cá' },
  { key: 'ga', emoji: '🐓', name: 'Gà' },
  { key: 'nai', emoji: '🦌', name: 'Nai' },
];

const fill = (template, user) => template.replace('{name}', () => mention(user));

function shipVerdict(score) {
  if (score < 30) return '💔 Chỉ hợp làm bạn thân thôi nha';
  if (score < 60) return '🤝 Có duyên nhưng cần thêm chút thời gian';
  if (score < 85) return '💕 Cặp đôi tiềm năng đó nha!';
  return '💞 Trời sinh một cặp, nhớ mời mình đám cưới nha! 🎊';
}

function checkVerdict(score) {
  if (score < 30) return pick(CHECK_VERDICT.low);
  if (score < 60) return pick(CHECK_VERDICT.mid);
  if (score < 90) return pick(CHECK_VERDICT.high);
  return pick(CHECK_VERDICT.max);
}

function vibeLevel(active) {
  if (active >= 15) return '🔥 Nóng hổi như lò rèn!';
  if (active >= 6) return '😄 Sôi nổi, vui vẻ ghê!';
  if (active >= 2) return '🙂 Rôm rả nhẹ nhàng';
  return '😴 Yên ắng như ao làng, ai hô một tiếng coi!';
}

async function handleFun(env, msg, cmd, args) {
  if (!FUN_COMMANDS.has(cmd)) return false;
  try {
    await runFun(env, msg, cmd, args);
  } catch (err) {
    console.error(`[fun] lỗi lệnh /${cmd}:`, err);
    await reply(env, msg, '😵 Mình bị choáng xíu, thử lại sau nha!');
  }
  return true;
}

async function runFun(env, msg, cmd, args) {
  switch (cmd) {
    case 'roast': {
      const { target, error } = await resolveTarget(env, msg, args);
      if (error) return reply(env, msg, error);
      const user = target ? { id: target.id, first_name: target.name } : msg.from;
      return reply(env, msg, `🔥 ${fill(pick(ROASTS), user)}`);
    }

    case 'khen': {
      const { target, error } = await resolveTarget(env, msg, args);
      if (error) return reply(env, msg, error);
      const user = target ? { id: target.id, first_name: target.name } : msg.from;
      return reply(env, msg, `💐 ${fill(pick(KHEN), user)}`);
    }

    case 'ship': {
      let a;
      let b;
      const replied = msg.reply_to_message?.from;
      if (replied && !replied.is_bot && msg.from) {
        a = displayName(msg.from);
        b = displayName(replied);
      } else {
        const parts = args.split(/\s*\+\s*/).map((s) => s.trim()).filter(Boolean);
        if (parts.length < 2) {
          return reply(env, msg, '💘 Cú pháp: <code>/ship Tên1 + Tên2</code> hoặc reply tin nhắn của ai đó rồi gõ /ship');
        }
        [a, b] = parts;
      }
      const score = hashStr([foldVi(a), foldVi(b)].sort().join('|')) % 101;
      const filled = Math.round(score / 10);
      const bar = '❤️'.repeat(filled) + '🤍'.repeat(10 - filled);
      return reply(
        env,
        msg,
        `💘 <b>${escapeHtml(a)}</b> ✖️ <b>${escapeHtml(b)}</b>\n${bar}\n<b>${score}%</b> — ${shipVerdict(score)}`
      );
    }

    case 'check': {
      if (!args) return reply(env, msg, '🧪 Cú pháp: <code>/check [chủ đề]</code>, ví dụ: /check độ đẹp trai của tôi');
      const score = randInt(0, 100);
      return reply(
        env,
        msg,
        `🧪 Máy đo <b>${escapeHtml(args.slice(0, 80))}</b>\n📊 Kết quả: <b>${score}%</b>\n💬 ${checkVerdict(score)}`
      );
    }

    case 'choose': {
      const options = args.split(/[|,]/).map((s) => s.trim()).filter(Boolean);
      if (options.length < 2) return reply(env, msg, '🎯 Cú pháp: <code>/choose A | B | C</code>');
      return reply(env, msg, `🎯 Quản gia chọn: <b>${escapeHtml(pick(options))}</b> ✨`);
    }

    case 'taixiu': {
      const chatId = msg.chat.id;
      const dice = await withProgress(
        env,
        chatId,
        async (set) => {
          await sleep(1500);
          const values = await rollDiceSet(env, chatId, 3);
          await set('🖌️ Đang vẽ kết quả...');
          const total = values.reduce((a, b) => a + b, 0);
          const triple = values[0] === values[1] && values[1] === values[2];
          const spec = {
            title: 'TÀI XỈU',
            headline: `TỔNG ${total}`,
            values,
            footer: [triple ? 'BÃO: nhà cái ăn hết' : `Tổng ${total} điểm`],
          };
          const sent = await renderAndSendBanner(env, chatId, await bannerStyleOf(), 'dice', spec, `🎲 Tổng: <b>${total}</b>`);
          if (!sent) await sendHtml(env, chatId, `🎲 ${values.join(' - ')} = <b>${total}</b>`);
          return values;
        },
        'Đang tung xúc xắc...'
      );
      const total = dice[0] + dice[1] + dice[2];
      const triple = dice[0] === dice[1] && dice[1] === dice[2];
      const result = triple ? 'BÃO 💥 (nhà cái ăn hết)' : total >= 11 ? 'TÀI 🔴' : 'XỈU 🔵';
      const guess = foldVi(args);
      let line = '';
      if (guess === 'tai' || guess === 'xiu') {
        if (triple) line = '\n💥 Bão thì nhà cái ăn sạch, không ai thắng nha!';
        else if (guess === (total >= 11 ? 'tai' : 'xiu')) line = '\n🎉 Bạn đoán đúng, quá đỉnh!';
        else line = '\n😭 Sai rồi, thử lại ván sau nha!';
      }
      return reply(env, msg, `🏁 Kết quả: <b>${result}</b>${line}`);
    }

    case 'baucua': {
      const rolls = [pick(BAU_CUA), pick(BAU_CUA), pick(BAU_CUA)];
      const guess = foldVi(args);
      let line = '';
      if (guess) {
        if (!BAU_CUA.some((b) => b.key === guess)) {
          line = '\n🤔 Gõ tên: bầu, cua, tôm, cá, gà hoặc nai nha';
        } else {
          const hits = rolls.filter((r) => r.key === guess).length;
          line = hits
            ? `\n🎯 Trúng <b>${hits}</b> con! Tỷ lệ cao ghê 🤑`
            : '\n😅 Không trúng con nào, ván sau nha!';
        }
      }
      return reply(env, msg, `🎲 ${rolls.map((r) => `${r.emoji} ${r.name}`).join(' | ')}${line}`);
    }

    case 'coinflip': {
      const side = pick([
        { name: 'Ngửa', icon: '🌕' },
        { name: 'Sấp', icon: '🌑' },
      ]);
      return reply(env, msg, `🪙 Đồng xu rơi xuống: <b>${side.name}</b> ${side.icon}`);
    }

    case 'roll': {
      let max = parseInt(args, 10);
      if (!Number.isFinite(max) || max < 1) max = 100;
      max = Math.min(max, 1_000_000_000);
      return reply(env, msg, `🎰 Roll từ 1 đến ${max}: <b>${randInt(1, max)}</b>`);
    }

    case '8ball': {
      if (!args) return reply(env, msg, '🎱 Hỏi gì đi chứ, ví dụ: <code>/8ball tối nay có ăn lẩu không?</code>');
      return reply(env, msg, `🎱 <i>${escapeHtml(args.slice(0, 200))}</i>\n→ ${pick(EIGHT_BALL)}`);
    }

    case 'fortune': {
      const seed = hashStr(`${msg.from.id}|${dailyKey(new Date())}`);
      const stars = (seed % 5) + 1;
      return reply(
        env,
        msg,
        `🔮 <b>Vận may hôm nay</b> của ${mention(msg.from)}\n${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}\n${FORTUNES[seed % FORTUNES.length]}`
      );
    }

    case 'quote':
      return reply(env, msg, `💬 <b>Quản gia nói:</b>\n<i>${pick(QUOTES)}</i>`);

    case 'topchat': {
      const rows = await getTopChat(env, msg.chat.id, 10);
      if (!rows.length) return reply(env, msg, '📭 Chưa có dữ liệu. Mọi người nói chuyện nhiều vào nha 😆');
      const medals = ['🥇', '🥈', '🥉'];
      const lines = rows.map(
        (r, i) => `${medals[i] ?? `${i + 1}.`} <b>${escapeHtml(r.name || 'Ẩn danh')}</b> — ${r.messages} tin 💬`
      );
      return reply(env, msg, `🏆 <b>Top nói nhiều nhất</b>\n${lines.join('\n')}`);
    }

    case 'vibe': {
      const active = await countActiveUsers(env, msg.chat.id, 3600);
      return reply(
        env,
        msg,
        `🌡️ <b>Vibe nhóm lúc này</b>\n${vibeLevel(active)}\n👥 ${active} người đã nói chuyện trong 1 giờ qua`
      );
    }

    case 'mood': {
      const active = await countActiveUsers(env, msg.chat.id, 3600);
      const cfg = await getGroupConfig(env, msg.chat.id);
      let weatherLine = '';
      try {
        const w = await getCityWeather(env, cfg.city);
        if (w) {
          const [desc, icon] = describeWeather(w.code);
          weatherLine = `\n${icon} ${escapeHtml(cfg.city)}: ${w.temp}°C, ${desc}\n${pick(conditionLines(w))}`;
        }
      } catch (err) {
        console.error('[mood] lấy thời tiết lỗi:', err);
      }
      const tail = active >= 6 ? pick(MOOD_HYPE) : active >= 2 ? pick(MOOD_CHILL) : pick(MOOD_TEASE);
      return reply(env, msg, `🧠 <b>Đoán vibe nhóm</b>\n${vibeLevel(active)}${weatherLine}\n\n${tail}`);
    }

    default:
      return;
  }
}

/* ======================================================================
 * LỆNH: TIỆN ÍCH, CHÀO MỪNG, AFK
 * ====================================================================== */

const afkKey = (chatId, userId) => `afk:${chatId}:${userId}`;
const afkNameKey = (chatId, username) => `afkname:${chatId}:${String(username).toLowerCase()}`;

/** Thông báo lỗi dễ hiểu cho người dùng; lỗi thiếu bảng thì chỉ cách sửa. */
function friendlyError(err) {
  const m = String(err?.message || err);
  if (/no such (table|column)/i.test(m)) {
    return '🗄️ Database chưa được nâng cấp. Admin chạy <code>migrate_v2.sql</code> rồi thử lại nha.';
  }
  return `🛠️ Có lỗi: ${escapeHtml(m).slice(0, 200)}`;
}

async function handleUtility(env, msg, cmd, args) {
  if (!UTILITY_COMMANDS.has(cmd)) return false;
  try {
    await runUtility(env, msg, cmd, args);
  } catch (err) {
    console.error(`[utility] lỗi lệnh /${cmd}:`, err);
    await reply(env, msg, friendlyError(err));
  }
  return true;
}

async function runUtility(env, msg, cmd, args) {
  switch (cmd) {
    case 'start':
      return say(env, msg, '👋 Xin chào! Mình là <b>Quản Gia Hài Hước</b>. Gõ /help để xem mình làm được gì nha!');

    case 'help':
      return say(env, msg, HELP_TEXT);

    case 'id': {
      if (args) {
        const { target, error } = await resolveTarget(env, msg, args);
        if (!target) {
          return reply(
            env,
            msg,
            error || '🔎 Dùng: <code>/id @tên</code>, hoặc reply tin của họ rồi gõ <code>/id</code>'
          );
        }
        return reply(env, msg, `🆔 ID của <b>${escapeHtml(target.name)}</b>: <code>${target.id}</code>`);
      }
      const lines = [`🆔 Chat ID: <code>${msg.chat.id}</code>`];
      if (msg.from) lines.push(`👤 User ID: <code>${msg.from.id}</code>`);
      const replied = msg.reply_to_message?.from;
      if (replied) lines.push(`↩️ ID người được reply: <code>${replied.id}</code>`);
      return reply(env, msg, lines.join('\n'));
    }

    case 'afk': {
      const user = msg.from;
      const reason = args || 'bận chút';
      await env.BOT_KV.put(
        afkKey(msg.chat.id, user.id),
        JSON.stringify({ reason, since: nowSec(), name: displayName(user) }),
        { expirationTtl: AFK_TTL_SEC }
      );
      if (user.username) {
        await env.BOT_KV.put(afkNameKey(msg.chat.id, user.username), String(user.id), {
          expirationTtl: AFK_TTL_SEC,
        });
      }
      return reply(env, msg, `😴 ${mention(user)} đã AFK: <i>${escapeHtml(reason)}</i>. Ai tag sẽ được mình báo nha!`);
    }

    case 'rules': {
      const rules = await env.BOT_KV.get(`rules:${msg.chat.id}`);
      const body = rules ? escapeHtml(rules) : 'Chưa có nội quy nha. Admin dùng /setrules [nội dung] để đặt nhé!';
      return reply(env, msg, `📜 <b>Nội quy nhóm</b>\n${body}`);
    }

    case 'weather': {
      let city = args;
      if (!city && msg.chat.type !== 'private') {
        const cfg = await getGroupConfig(env, msg.chat.id);
        city = cfg.city;
      }
      city = city || env.DEFAULT_CITY || FALLBACK_CITY;

      let w = null;
      try {
        w = await getCityWeather(env, city);
      } catch (err) {
        console.error('[weather] lỗi:', err);
      }
      if (!w) {
        return reply(
          env,
          msg,
          `🗺️ Mình không tìm thấy thời tiết của "<b>${escapeHtml(city)}</b>". Thử tên khác như "Hà Nội" hoặc "Đà Nẵng" nha!`
        );
      }
      return reply(
        env,
        msg,
        [weatherCard(w, w.city), '', ...conditionLines(w), '', `👕 <i>${escapeHtml(outfitFor(w.temp))}</i>`].join('\n')
      );
    }

    case 'time': {
      const tz = env.TIMEZONE || FALLBACK_TZ;
      const text = new Intl.DateTimeFormat('vi-VN', {
        timeZone: tz,
        weekday: 'long',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(new Date());
      return reply(env, msg, `🕒 Bây giờ ở Việt Nam là: <b>${escapeHtml(text)}</b>`);
    }

    case 'remind':
      return runRemind(env, msg, args);

    case 'birthday':
      return runBirthday(env, msg, args);

    case 'poll': {
      const parts = args.split('|').map((x) => x.trim()).filter(Boolean);
      if (parts.length < 3) {
        return reply(env, msg, '📊 Cú pháp: <code>/poll Câu hỏi | A | B | C</code>');
      }
      const [question, ...opts] = parts;
      const res = await callTg(env, 'sendPoll', {
        chat_id: msg.chat.id,
        question: question.slice(0, 300),
        options: opts.slice(0, 10).map((o) => ({ text: o.slice(0, 100) })),
        ...threadExtra(msg),
      });
      if (!res.ok) {
        return reply(env, msg, `📊 Không tạo được bình chọn: ${escapeHtml(res.description || 'lỗi không rõ')}`);
      }
      return;
    }

    case 'stats': {
      const { results } = await env.BOT_DB.prepare(
        `SELECT hour, SUM(count) AS n FROM msg_log WHERE chat_id = ?1 AND day = ?2 GROUP BY hour`
      )
        .bind(msg.chat.id, vnDay())
        .all();
      const perHour = Array(24).fill(0);
      for (const r of results || []) perHour[r.hour] = r.n;
      const max = Math.max(...perHour, 1);
      const bars = '▁▂▃▄▅▆▇█';
      const rows = perHour.map((n, h) => {
        const bar = n ? bars[Math.min(7, Math.floor((n / max) * 7.999))] : '·';
        return `${pad2(h)}h ${bar} ${n}`;
      });
      const total = perHour.reduce((a, b) => a + b, 0);
      return reply(env, msg, `📊 <b>Tin nhắn hôm nay: ${total} tin</b>\n<pre>${rows.join('\n')}</pre>`);
    }

    case 'noitu': {
      const key = `noitu:${msg.chat.id}`;
      const sub = foldVi(args);
      if (sub === 'start' || sub === 'stop') {
        if (!(await isAdmin(env, msg.chat.id, msg.from.id))) {
          return reply(env, msg, '🚫 Chỉ admin mới bật hoặc tắt được nối từ nha!');
        }
        if (sub === 'stop') {
          await env.BOT_KV.delete(key);
          return reply(env, msg, '🛑 Đã tắt trò nối từ. Xem điểm bằng <code>/noitu</code>.');
        }
        await env.BOT_KV.put(
          key,
          JSON.stringify({ on: true, last: null, lastWord: null, lastUser: null, used: [], score: {} })
        );
        return say(
          env,
          msg,
          '🎮 <b>Nối từ bắt đầu!</b> Gõ <code>+cụm từ</code> (từ 2 tiếng trở lên). Nối đúng được +1 điểm, không được nối hai lần liên tiếp nha.'
        );
      }
      const state = await env.BOT_KV.get(key, 'json');
      if (!state?.on) {
        return reply(env, msg, '🎮 Trò nối từ chưa bật. Admin gõ <code>/noitu start</code> nha!');
      }
      const board = Object.values(state.score || {})
        .sort((a, b) => b.pts - a.pts)
        .slice(0, 10);
      const lines = board.length
        ? board.map((r, i) => `${i + 1}. ${escapeHtml(r.name)} — ${r.pts} điểm`)
        : ['Chưa có ai nối được'];
      const next = state.lastWord ? `\n\n👉 Từ kế tiếp bắt đầu bằng <b>${escapeHtml(state.lastWord)}</b>` : '';
      return reply(env, msg, `🎮 <b>Bảng điểm nối từ</b>\n${lines.join('\n')}${next}`);
    }

    case 'mail':
      return runMail(env, msg, args);

    case 'version':
      return reply(env, msg, `🤖 <b>Quản gia Hài hước</b> phiên bản <b>${BOT_VERSION}</b>\n📝 ${escapeHtml(BOT_VERSION_NOTE)}`);

    case 'card':
      return runCard(env, msg, args);

    case 'duel':
      return runDuel(env, msg, args);

    case 'ping': {
      const lag = Math.max(0, Date.now() / 1000 - msg.date);
      return reply(env, msg, `🏓 Pong! Tin của bạn đến mình sau khoảng <b>${lag.toFixed(1)} giây</b> (ước lượng)`);
    }

    default:
      return;
  }
}

async function handleMembership(env, msg) {
  const chatId = msg.chat.id;
  const welcomeTpl = await env.BOT_KV.get(`welcome:${chatId}`);
  const botName = String(env.BOT_USERNAME || '').replace(/^@/, '').toLowerCase();

  if (msg.new_chat_members?.length) {
    for (const member of msg.new_chat_members) {
      if (member.is_bot) {
        if (botName && member.username && member.username.toLowerCase() === botName) {
          await say(env, msg, '🤖 Cảm ơn đã thêm mình vào nhóm! Nhớ cấp quyền admin để mình làm việc nha 🛠️');
        }
        continue;
      }
      await rememberUser(env, chatId, member);
      if (await captchaOn(env, chatId)) {
        await startCaptcha(env, msg.chat, member);
        continue;
      }
      if (await verifyOn(env, chatId)) {
        await startVerify(env, msg.chat, member);
        continue;
      }
      if (await cardOn(env, chatId)) {
        await sendWelcomeCard(env, msg.chat, member);
        continue;
      }
      if (welcomeTpl === '__OFF__') continue;

      const text = welcomeTpl
        ? escapeHtml(welcomeTpl).replaceAll('{name}', () => mention(member))
        : `👋 Chào mừng ${mention(member)} đến với nhóm! Đọc /rules rồi cùng vui vẻ nha 🎉`;
      await say(env, msg, text);
    }
  }

  if (msg.left_chat_member && !msg.left_chat_member.is_bot) {
    await say(env, msg, `🚪 ${mention(msg.left_chat_member)} vừa rời nhóm. Bye bye nha, hẹn gặp lại! 👋`);
  }
}

/** Gỡ AFK khi người AFK nhắn lại; báo AFK khi có người tag hoặc reply (tối đa 3 người). */
async function handleAfk(env, msg, cmd) {
  const chatId = msg.chat.id;
  const user = msg.from;
  if (!user) return;

  if (cmd !== 'afk') {
    const own = await env.BOT_KV.get(afkKey(chatId, user.id), 'json');
    if (own) {
      await env.BOT_KV.delete(afkKey(chatId, user.id));
      if (user.username) await env.BOT_KV.delete(afkNameKey(chatId, user.username));
      const minutes = Math.max(1, Math.round((nowSec() - own.since) / 60));
      await say(env, msg, `🎉 Chào mừng ${mention(user)} quay lại! Vắng ${minutes} phút nha 😆`);
    }
  }

  const targets = new Map();
  const text = msg.text || msg.caption || '';
  const entities = msg.entities || msg.caption_entities || [];

  for (const e of entities) {
    if (e.type === 'text_mention' && e.user) {
      targets.set(e.user.id, displayName(e.user));
    } else if (e.type === 'mention') {
      const uname = text.slice(e.offset + 1, e.offset + e.length);
      const id = await env.BOT_KV.get(afkNameKey(chatId, uname));
      if (id) targets.set(Number(id), uname);
    }
  }

  const replied = msg.reply_to_message?.from;
  if (replied && !replied.is_bot) targets.set(replied.id, displayName(replied));
  targets.delete(user.id);

  let notified = 0;
  for (const [id, name] of targets) {
    if (notified >= 3) break;
    const afk = await env.BOT_KV.get(afkKey(chatId, id), 'json');
    if (!afk) continue;
    const minutes = Math.max(1, Math.round((nowSec() - afk.since) / 60));
    await say(
      env,
      msg,
      `😴 ${mentionById(id, name)} đang AFK từ ${minutes} phút trước: <i>${escapeHtml(afk.reason)}</i>. Đợi chút nha!`
    );
    notified++;
  }
}

/* ======================================================================
 * ĐIỀU PHỐI (ROUTER)
 * ====================================================================== */

async function dispatch(env, msg, info) {
  const expected = String(env.BOT_USERNAME || '').replace(/^@/, '').toLowerCase();
  if (info.bot && expected && info.bot.toLowerCase() !== expected) return;

  if (await handleUtility(env, msg, info.cmd, info.args)) return;
  if (await handleFun(env, msg, info.cmd, info.args)) return;
  await handleAdmin(env, msg, info.cmd, info.args);
}

async function handleGroup(env, msg) {
  await ensureGroup(env, msg.chat);

  if (msg.new_chat_members || msg.left_chat_member) {
    return handleMembership(env, msg);
  }

  const anonAdmin = msg.sender_chat?.id === msg.chat.id;
  if (!msg.from || (msg.from.is_bot && !anonAdmin)) return;

  const cfg = await getGroupConfig(env, msg.chat.id);

  if (anonAdmin) {
    const info = parseCommand(msg.text || '');
    if (info) await dispatch(env, msg, info);
    return;
  }

  const { windowCount, total } = await recordActivity(
    env,
    msg.chat.id,
    { id: msg.from.id, name: displayName(msg.from), username: msg.from.username },
    SPAM_WINDOW_SEC
  );
  await logMsgHour(env, msg.chat.id, msg.from.id);

  if (await moderate(env, msg, cfg, windowCount)) return;
  await maybeLevelUp(env, msg, total);
  if (await handleDuplicate(env, msg, cfg)) return;
  if (await handleNoitu(env, msg)) return;

  const info = parseCommand(msg.text || '');
  await handleAfk(env, msg, info?.cmd);
  if (info && !(await canUseBot(env, msg, info.cmd))) {
    return reply(env, msg, '🔒 Bot đang chỉ cho admin dùng. Admin gõ <code>/botmode all</code> để mở lại.');
  }
  if (info) await dispatch(env, msg, info);
}

async function handlePrivate(env, msg) {
  if (await handleCaptchaStart(env, msg)) return;
  if (!msg.from || msg.from.is_bot) return;
  const info = parseCommand(msg.text || '');
  if (!info) return say(env, msg, '🤖 Xin chào! Gõ /help để xem mình làm được gì nha.');
  return dispatch(env, msg, info);
}

async function processUpdate(env, update) {
  if (update.chat_member) return handleChatMember(env, update.chat_member);
  if (update.callback_query) return handleCallback(env, update.callback_query);
  const msg = update.message;
  if (!msg?.chat) return;
  if (msg.chat.type === 'private') return handlePrivate(env, msg);
  if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') return handleGroup(env, msg);
}

/* ======================================================================
 * TÍNH NĂNG MỚI: nối từ, tổng kết tuần, tagall, nhắc việc, sinh nhật,
 * bình chọn, xác nhận nội quy, chống lặp nội dung, thống kê theo giờ
 * ====================================================================== */

const MINUTE_CRON = '* * * * *';
const WEEKLY_CRON = '0 2 * * 0';
const VERIFY_TIMEOUT_SEC = 600;
const TAGALL_MAX = 50;
const DUP_LIMIT = 3;
const NOITU_MAX_USED = 400;
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const pad2 = (n) => String(n).padStart(2, '0');
const vnNow = () => new Date(Date.now() + 7 * 3600 * 1000);
const vnHour = () => vnNow().getUTCHours();
const vnDay = () => vnNow().toISOString().slice(0, 10);
const daysAgoKey = (n) => new Date(Date.now() + 7 * 3600 * 1000 - n * 86400 * 1000).toISOString().slice(0, 10);

/* ---- Thống kê theo giờ ---- */

async function logMsgHour(env, chatId, userId) {
  try {
    await env.BOT_DB.prepare(
      `INSERT INTO msg_log (chat_id, day, hour, user_id, count) VALUES (?1, ?2, ?3, ?4, 1)
       ON CONFLICT(chat_id, day, hour, user_id) DO UPDATE SET count = msg_log.count + 1`
    )
      .bind(chatId, vnDay(), vnHour(), userId)
      .run();
  } catch (err) {
    console.error('[db] logMsgHour lỗi (đã chạy migrate_v2.sql chưa?):', err);
  }
}

/* ---- Chống gửi lặp cùng một nội dung ---- */

async function handleDuplicate(env, msg, cfg) {
  if (!cfg.anti_spam || !msg.text || msg.text.startsWith('/')) return false;
  const norm = foldVi(msg.text).replace(/\s+/g, ' ');
  if (norm.length < 2) return false;
  let dup = 0;
  try {
    const row = await env.BOT_DB.prepare(
      `UPDATE chat_stats SET dup_count = CASE WHEN last_hash = ?3 THEN dup_count + 1 ELSE 1 END, last_hash = ?3
       WHERE chat_id = ?1 AND user_id = ?2 RETURNING dup_count`
    )
      .bind(msg.chat.id, msg.from.id, hashStr(norm))
      .first();
    dup = row?.dup_count ?? 0;
  } catch (err) {
    console.error('[db] handleDuplicate lỗi (đã chạy migrate_v2.sql chưa?):', err);
    return false;
  }
  if (dup < DUP_LIMIT) return false;
  if (await isAdmin(env, msg.chat.id, msg.from.id)) return false;

  await env.BOT_DB.prepare(`UPDATE chat_stats SET dup_count = 0 WHERE chat_id = ?1 AND user_id = ?2`)
    .bind(msg.chat.id, msg.from.id)
    .run();
  await deleteMsg(env, msg.chat.id, msg.message_id);
  await applyWarn(env, msg, msg.from, 'Gửi lặp lại cùng một nội dung');
  return true;
}

/* ---- Trò nối từ: người chơi gõ "+cụm từ" ---- */

async function handleNoitu(env, msg) {
  const raw = (msg.text || '').trim();
  if (!raw.startsWith('+')) return false;
  const key = `noitu:${msg.chat.id}`;
  const state = await env.BOT_KV.get(key, 'json');
  if (!state?.on) return false;

  const phrase = raw.slice(1).trim().replace(/\s+/g, ' ');
  const folded = foldVi(phrase);
  const syl = folded.split(' ');
  if (syl.length < 2) {
    await reply(env, msg, '🔤 Cần ít nhất 2 tiếng nha, ví dụ: <code>+con mèo</code>');
    return true;
  }

  const uid = msg.from.id;
  if (state.lastUser === uid) {
    await reply(env, msg, '⏳ Đợi người khác nối đã nha!');
    return true;
  }
  if (state.last && syl[0] !== state.last) {
    await reply(env, msg, `❌ Phải bắt đầu bằng <b>${escapeHtml(state.lastWord)}</b> nha!`);
    return true;
  }
  if ((state.used || []).includes(folded)) {
    await reply(env, msg, '♻️ Cụm này dùng rồi, nghĩ cụm khác nha!');
    return true;
  }

  const score = state.score || {};
  const row = score[uid] || { name: displayName(msg.from), pts: 0 };
  row.name = displayName(msg.from);
  row.pts += 1;
  score[uid] = row;

  const lastWord = phrase.split(' ').pop();
  const next = {
    on: true,
    last: syl[syl.length - 1],
    lastWord,
    lastUser: uid,
    used: [...(state.used || []), folded].slice(-NOITU_MAX_USED),
    score,
  };
  await env.BOT_KV.put(key, JSON.stringify(next));
  await reply(
    env,
    msg,
    `✅ <b>${escapeHtml(phrase)}</b> (+1 điểm). Tiếp theo bắt đầu bằng <b>${escapeHtml(lastWord)}</b>, gõ <code>+...</code> nha!`
  );
  return true;
}

/* ---- Tag tất cả ---- */

async function runTagall(env, msg, text) {
  const { results } = await env.BOT_DB.prepare(
    `SELECT user_id, name FROM chat_stats WHERE chat_id = ?1 ORDER BY last_seen DESC LIMIT ?2`
  )
    .bind(msg.chat.id, TAGALL_MAX)
    .all();
  if (!results?.length) {
    return reply(env, msg, '📭 Chưa có thành viên nào để tag. Mọi người nhắn tin vài câu trước nha!');
  }
  const head = escapeHtml(text || '📢 Mọi người ơi, để ý nha!');
  const tags = results.map((r) => mentionById(r.user_id, r.name || 'thành viên')).join(' ');
  return say(env, msg, `${head}\n${tags}`);
}

/* ---- Nhắc việc ---- */

function parseRemindTime(token) {
  const dur = parseDuration(token);
  if (dur) return nowSec() + dur;
  const m = String(token).toLowerCase().match(/^(\d{1,2})[h:](\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  const vn = vnNow();
  let due = Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate(), hh, mm) - 7 * 3600 * 1000;
  if (due <= Date.now()) due += 86400 * 1000;
  return Math.floor(due / 1000);
}

async function runRemind(env, msg, args) {
  const m = args.match(/^(\S+)\s+([\s\S]+)$/);
  const due = m ? parseRemindTime(m[1]) : null;
  if (!due) {
    return reply(env, msg, '⏰ Cú pháp: <code>/remind 18h30 nội dung</code> hoặc <code>/remind 30m nội dung</code>');
  }
  await env.BOT_DB.prepare(
    `INSERT INTO reminders (chat_id, user_id, name, due_at, text, sent) VALUES (?1, ?2, ?3, ?4, ?5, 0)`
  )
    .bind(msg.chat.id, msg.from.id, displayName(msg.from), due, m[2].slice(0, 300))
    .run();
  const t = new Date(due * 1000 + 7 * 3600 * 1000);
  return reply(env, msg, `⏰ Được rồi! Mình sẽ nhắc bạn lúc <b>${pad2(t.getUTCHours())}:${pad2(t.getUTCMinutes())}</b> (giờ VN).`);
}

async function sendDueReminders(env) {
  const { results } = await env.BOT_DB.prepare(
    `SELECT id, chat_id, user_id, name, text FROM reminders WHERE sent = 0 AND due_at <= ?1 LIMIT 50`
  )
    .bind(nowSec())
    .all();
  for (const r of results || []) {
    await env.BOT_DB.prepare(`UPDATE reminders SET sent = 1 WHERE id = ?1`).bind(r.id).run();
    await sendHtml(
      env,
      r.chat_id,
      `⏰ ${mentionById(r.user_id, r.name || 'bạn')} nhắc nè: <i>${escapeHtml(r.text)}</i>`
    );
  }
}

/* ---- Sinh nhật ---- */

async function runBirthday(env, msg, args) {
  const chatId = msg.chat.id;
  const uid = msg.from.id;
  if (!args) {
    const row = await env.BOT_DB.prepare(`SELECT day, month FROM birthdays WHERE chat_id = ?1 AND user_id = ?2`)
      .bind(chatId, uid)
      .first();
    return reply(
      env,
      msg,
      row
        ? `🎂 Sinh nhật của bạn là <b>${pad2(row.day)}/${pad2(row.month)}</b>`
        : '🎂 Cú pháp: <code>/birthday 15/08</code> (ngày/tháng)'
    );
  }
  const m = args.match(/^(\d{1,2})[\/-](\d{1,2})$/);
  if (!m) return reply(env, msg, '🎂 Cú pháp: <code>/birthday 15/08</code> (ngày/tháng)');
  const day = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > DAYS_IN_MONTH[month - 1]) {
    return reply(env, msg, '🎂 Ngày không hợp lệ, thử lại nha!');
  }
  await env.BOT_DB.prepare(
    `INSERT INTO birthdays (chat_id, user_id, name, day, month) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT(chat_id, user_id) DO UPDATE SET name = excluded.name, day = excluded.day, month = excluded.month`
  )
    .bind(chatId, uid, displayName(msg.from), day, month)
    .run();
  return reply(env, msg, `🎂 Đã lưu sinh nhật <b>${pad2(day)}/${pad2(month)}</b>. Đến ngày đó mình sẽ chúc mừng nha! 🥳`);
}

async function sendBirthdays(env) {
  const vn = vnNow();
  const { results } = await env.BOT_DB.prepare(
    `SELECT chat_id, user_id, name FROM birthdays WHERE day = ?1 AND month = ?2 LIMIT 100`
  )
    .bind(vn.getUTCDate(), vn.getUTCMonth() + 1)
    .all();
  for (const b of results || []) {
    const caption = `🎂 Chúc mừng sinh nhật ${mentionById(b.user_id, b.name || 'bạn')}! 🥳`;
    const spec = {
      title: 'SINH NHẬT',
      headline: 'CHÚC MỪNG SINH NHẬT',
      name: b.name || 'Bạn',
      avatar: await avatarDataUri(env, b.user_id),
      lines: ['Chúc bạn một năm thật vui', 'Luôn khỏe mạnh và thật nhiều niềm vui!'],
    };
    await sendBannerOrText(env, b.chat_id, await bannerStyleOf(), 'single', spec, caption, caption);
  }
}

/* ---- Tổng kết tuần ---- */

async function sendWeeklySummary(env) {
  const { results: groups } = await env.BOT_DB.prepare(`SELECT chat_id FROM groups_config LIMIT ?1`)
    .bind(MAX_GROUPS_PER_RUN)
    .all();
  const since = daysAgoKey(7);
  const medals = ['🥇', '🥈', '🥉'];

  await mapLimit(groups || [], 6, async (g) => {
    const top = await env.BOT_DB.prepare(
      `SELECT l.user_id AS user_id, SUM(l.count) AS n, MAX(c.name) AS name
       FROM msg_log l
       LEFT JOIN chat_stats c ON c.chat_id = l.chat_id AND c.user_id = l.user_id
       WHERE l.chat_id = ?1 AND l.day >= ?2
       GROUP BY l.user_id ORDER BY n DESC LIMIT 5`
    )
      .bind(g.chat_id, since)
      .all();
    const total = await env.BOT_DB.prepare(
      `SELECT COALESCE(SUM(count), 0) AS n FROM msg_log WHERE chat_id = ?1 AND day >= ?2`
    )
      .bind(g.chat_id, since)
      .first();
    const warns = await env.BOT_DB.prepare(
      `SELECT COUNT(*) AS n FROM mod_logs WHERE chat_id = ?1 AND action = 'warn' AND created_at >= ?2`
    )
      .bind(g.chat_id, nowSec() - 7 * 86400)
      .first();

    const lines = (top.results || []).map(
      (r, i) => `${medals[i] ?? `${i + 1}.`} ${mentionById(r.user_id, r.name || 'Ẩn danh')} — ${r.n} tin`
    );
    const text = [
      '📅 <b>Tổng kết tuần</b>',
      `💬 Tổng: <b>${total?.n ?? 0}</b> tin · ⚠️ Cảnh cáo: <b>${warns?.n ?? 0}</b>`,
      '',
      '🏆 <b>Top nói nhiều</b>',
      ...(lines.length ? lines : ['Chưa có dữ liệu']),
      '',
      'Tuần mới vui vẻ nha cả nhà! 🎉',
    ].join('\n');
    const rows = (top.results || []).map((r) => ({ name: r.name || 'Ẩn danh', value: `${r.n} tin` }));
    await sendBannerOrText(
      env,
      g.chat_id,
      await bannerStyleOf(),
      'list',
      { title: 'TỔNG KẾT TUẦN', headline: 'TOP NÓI NHIỀU', rows: rows.length ? rows : [{ name: 'Chưa có dữ liệu', value: '' }] },
      text,
      text
    );
  });
}

/* ---- Xác nhận nội quy khi vào nhóm ---- */

async function verifyOn(env, chatId) {
  return (await env.BOT_KV.get(`verify:${chatId}`)) === '1';
}

async function startVerify(env, chat, member) {
  await callTg(env, 'restrictChatMember', {
    chat_id: chat.id,
    user_id: member.id,
    permissions: MUTED_PERMS,
    use_independent_chat_permissions: true,
  });
  const res = await callTg(env, 'sendMessage', {
    chat_id: chat.id,
    text: `👋 Chào ${mention(member)}! Đọc /rules rồi bấm nút bên dưới để được nói chuyện nha. Có ${Math.round(VERIFY_TIMEOUT_SEC / 60)} phút đó!`,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [[{ text: '✅ Tôi đã đọc nội quy', callback_data: `verify:${member.id}` }]],
    },
  });
  if (!res.ok || !res.result) return;
  await env.BOT_DB.prepare(
    `INSERT OR REPLACE INTO pending_verify (chat_id, user_id, message_id, due_at) VALUES (?1, ?2, ?3, ?4)`
  )
    .bind(chat.id, member.id, res.result.message_id, nowSec() + VERIFY_TIMEOUT_SEC)
    .run();
}

async function handleCallback(env, cq) {
  const data = cq.data || '';
  if (data.startsWith('cp:')) return handleCaptchaCallback(env, cq);
  if (!data.startsWith('verify:')) {
    return callTg(env, 'answerCallbackQuery', { callback_query_id: cq.id });
  }
  const uid = Number(data.split(':')[1]);
  if (cq.from?.id !== uid) {
    return callTg(env, 'answerCallbackQuery', {
      callback_query_id: cq.id,
      text: 'Nút này không dành cho bạn nha 😏',
      show_alert: true,
    });
  }
  const chatId = cq.message?.chat?.id;
  if (!chatId) return;
  try {
    await unmuteUser(env, chatId, uid);
  } catch (err) {
    console.error('[verify] unmute lỗi:', err);
  }
  await env.BOT_DB.prepare(`DELETE FROM pending_verify WHERE chat_id = ?1 AND user_id = ?2`)
    .bind(chatId, uid)
    .run();
  if (cq.message?.message_id) await deleteMsg(env, chatId, cq.message.message_id);
  return callTg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: '✅ Cảm ơn, chào mừng bạn!' });
}

async function expireVerifications(env) {
  const { results } = await env.BOT_DB.prepare(
    `SELECT chat_id, user_id, message_id FROM pending_verify WHERE due_at <= ?1 LIMIT 50`
  )
    .bind(nowSec())
    .all();
  for (const p of results || []) {
    await env.BOT_DB.prepare(`DELETE FROM pending_verify WHERE chat_id = ?1 AND user_id = ?2`)
      .bind(p.chat_id, p.user_id)
      .run();
    await deleteMsg(env, p.chat_id, p.message_id);
    await sendHtml(
      env,
      p.chat_id,
      `⏰ ${mentionById(p.user_id, 'Thành viên mới')} chưa xác nhận nội quy nên vẫn bị câm. Admin dùng /unmute nếu cần nha.`
    );
  }
}

/* ---- Job chạy mỗi phút ---- */

async function runMinuteJobs(env) {
  await sendDueReminders(env);
  await expireVerifications(env);
}

/* ======================================================================
 * THẺ ĐẸP: chào mừng có ảnh, thẻ người chơi, đấu xúc xắc
 * ====================================================================== */

async function cardOn(env, chatId) {
  return (await env.BOT_KV.get(`welcomecard:${chatId}`)) === '1';
}

/** Ảnh đại diện dạng data URI để nhúng vào thẻ; không có thì trả về null. */
async function fetchAvatarDataUri(env, userId) {
  const photos = await callTg(env, 'getUserProfilePhotos', { user_id: userId, limit: 1 });
  const sizes = photos.result?.photos?.[0];
  if (!photos.ok || !sizes?.length) return null;
  const file = await callTg(env, 'getFile', { file_id: sizes[sizes.length - 1].file_id });
  if (!file.ok || !file.result?.file_path) return null;
  const res = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${file.result.file_path}`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const mime = bytes[0] === 0x89 ? 'image/png' : 'image/jpeg';
  return `data:${mime};base64,${btoa(bin)}`;
}

const AVATAR_CACHE = new Map();
const AVATAR_TTL_MS = 600000;

/** Ảnh đại diện, cache 10 phút trong bộ nhớ để tránh gọi getUserProfilePhotos và getFile liên tục. */
async function avatarDataUri(env, userId) {
  const hit = AVATAR_CACHE.get(String(userId));
  if (hit && hit.exp > Date.now()) return hit.v;
  const v = await fetchAvatarDataUri(env, userId);
  if (AVATAR_CACHE.size >= 100) AVATAR_CACHE.clear();
  AVATAR_CACHE.set(String(userId), { v, exp: Date.now() + AVATAR_TTL_MS });
  return v;
}

/** Tải ảnh PNG lên Telegram kèm chú thích. */
async function sendPngCard(env, chatId, png, caption) {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('photo', new Blob([png], { type: 'image/png' }), 'card.png');
  form.append('caption', withCredit(caption).slice(0, 1024));
  form.append('parse_mode', 'HTML');
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(15000),
  });
  return res.json();
}

/** Vẽ thẻ rồi gửi. Trả về false nếu lỗi để bên gọi gửi bản chữ thay thế. */
async function sendRenderedCard(env, chatId, user, style, fields, caption) {
  try {
    const avatar = await avatarDataUri(env, user.id);
    const name = user.name ?? displayName(user);
    return await withProgress(env, chatId, async (set) => {
      await set('🖌️ Đang vẽ thẻ...');
      let png;
      try {
        png = await renderCardPng(style, { ...fields, name, avatar });
      } catch (err) {
        console.error('[card] vẽ lỗi, thử lại không có ảnh đại diện:', err);
        png = await renderCardPng(style, { ...fields, name, avatar: null });
      }
      const res = await sendPngCard(env, chatId, png, caption);
      if (!res.ok) console.error('[card] Telegram từ chối ảnh:', res.description);
      return res.ok;
    });
  } catch (err) {
    console.error('[card] lỗi vẽ thẻ:', err);
    return false;
  }
}

async function welcomeStyle() {
  return 'brutal';
}

async function sendWelcomeCard(env, chat, member) {
  const style = await welcomeStyle();
  const caption = `${boldName(member)} vừa vào nhóm!\nĐọc /rules rồi cùng quẩy nha 🔥`;
  const ok = await sendRenderedCard(
    env,
    chat.id,
    member,
    style,
    { title: 'NEW PLAYER', subtitle: 'Chào mừng!', total: 0, week: 0, rank: null, power: 0 },
    caption
  );
  if (!ok) {
    await sendHtml(env, chat.id, `👋 Chào mừng ${mention(member)} đến với nhóm! Đọc /rules rồi cùng vui vẻ nha 🎉`);
  }
}

/** Tên in đậm, viết hoa, bấm được để tag. */
function boldName(user) {
  return `<a href="tg://user?id=${user.id}"><b>${escapeHtml(displayName(user).toUpperCase())}</b></a>`;
}

async function runCard(env, msg, args) {
  const parts = String(args || '').split(/\s+/).filter(Boolean);
  const style = 'brutal';
  const rest = parts.join(' ');

  let target = { id: msg.from.id, name: displayName(msg.from) };
  if (rest || msg.reply_to_message) {
    const r = await resolveTarget(env, msg, rest);
    if (!r.target) {
      return reply(env, msg, r.error || '🎯 Dùng: <code>/card [@tên]</code>');
    }
    target = r.target;
  }

  const chatId = msg.chat.id;
  const [row, week, today, members, warns] = await Promise.all([
    env.BOT_DB.prepare(`SELECT messages, last_seen, username FROM chat_stats WHERE chat_id = ?1 AND user_id = ?2`)
      .bind(chatId, target.id)
      .first(),
    env.BOT_DB.prepare(
      `SELECT COALESCE(SUM(count), 0) AS n FROM msg_log WHERE chat_id = ?1 AND user_id = ?2 AND day >= ?3`
    )
      .bind(chatId, target.id, daysAgoKey(7))
      .first(),
    env.BOT_DB.prepare(
      `SELECT COALESCE(SUM(count), 0) AS n FROM msg_log WHERE chat_id = ?1 AND user_id = ?2 AND day = ?3`
    )
      .bind(chatId, target.id, vnDay())
      .first(),
    env.BOT_DB.prepare(`SELECT COUNT(*) AS n FROM chat_stats WHERE chat_id = ?1 AND user_id > 0`)
      .bind(chatId)
      .first(),
    env.BOT_DB.prepare(`SELECT count FROM warns WHERE chat_id = ?1 AND user_id = ?2`)
      .bind(chatId, target.id)
      .first(),
  ]);
  const above = await env.BOT_DB.prepare(`SELECT COUNT(*) AS n FROM chat_stats WHERE chat_id = ?1 AND messages > ?2`)
    .bind(chatId, row?.messages ?? 0)
    .first();

  const total = row?.messages ?? 0;
  const weekN = week?.n ?? 0;
  const todayN = today?.n ?? 0;
  const rank = (above?.n ?? 0) + 1;
  const power = Math.min(10, Math.round(Math.log2(weekN + 1) * 2));
  const username = row?.username ? ` @${escapeHtml(row.username)}` : '';
  const lastSeen = row?.last_seen ? formatVnTime(row.last_seen) : 'chưa rõ';
  const bar = '▓'.repeat(power) + '░'.repeat(10 - power);

  const fields = {
    title: 'PLAYER CARD',
    subtitle: `ID: ${target.id}`,
    total,
    week: weekN,
    rank,
    power,
  };
  const lines = [
    `🎴 <b>${escapeHtml(target.name)}</b>${username}`,
    `🆔 ID: <code>${target.id}</code>`,
    `💬 Tổng tin: <b>${total}</b> · Hôm nay: <b>${todayN}</b>`,
    `📅 7 ngày qua: <b>${weekN}</b>`,
    `🏆 Hạng: <b>#${rank}</b> / ${members?.n ?? 0} thành viên`,
    `⚠️ Cảnh cáo: <b>${warns?.count ?? 0}/${WARN_LIMIT}</b>`,
    `🕒 Hoạt động gần nhất: ${lastSeen}`,
    `🔥 Độ gắt: <code>${bar}</code>`,
  ];

  const ok = await sendRenderedCard(env, chatId, target, style, fields, lines.join('\n'));
  if (ok) return;
  return sendHtml(env, chatId, lines.join('\n'));
}

/** Định dạng thời gian (epoch giây) theo giờ Việt Nam. */
function formatVnTime(sec) {
  const d = new Date(sec * 1000 + 7 * 3600 * 1000);
  return `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

async function runDuel(env, msg, args) {
  const chatId = msg.chat.id;
  const key = `duel:${chatId}`;
  if (foldVi(args) === 'top') {
    const board = (await env.BOT_KV.get(key, 'json')) || {};
    const rows = Object.values(board).sort((a, b) => b.w - a.w).slice(0, 10);
    if (!rows.length) {
      return reply(env, msg, '⚔️ Chưa có trận nào. Dùng <code>/duel @tên</code> hoặc reply tin của ai đó để thách đấu!');
    }
    return reply(
      env,
      msg,
      ['⚔️ <b>Bảng đấu xúc xắc</b>', ...rows.map((r, i) => `${i + 1}. ${escapeHtml(r.name)} — ${r.w}W/${r.l}L`)].join('\n')
    );
  }

  const r = await resolveTarget(env, msg, args);
  if (!r.target) {
    return reply(env, msg, r.error || '⚔️ Dùng: <code>/duel @tên</code>, reply tin của họ, hoặc <code>/duel top</code>');
  }
  const me = { id: msg.from.id, name: displayName(msg.from) };
  const them = r.target;
  if (them.id === me.id) return reply(env, msg, '🤡 Tự thách đấu chính mình à? Tìm người khác đi!');

  const [a, b] = await withProgress(
    env,
    msg.chat.id,
    async () => {
      await sleep(1500);
      return rollDiceSet(env, msg.chat.id, 2);
    },
    'Đang tung xúc xắc...'
  );
  const tie = a === b;
  const winner = a > b ? me : them;
  const loser = a > b ? them : me;

  if (!tie) {
    const board = (await env.BOT_KV.get(key, 'json')) || {};
    const w = board[winner.id] || { name: winner.name, w: 0, l: 0 };
    w.name = winner.name;
    w.w += 1;
    board[winner.id] = w;
    const l = board[loser.id] || { name: loser.name, w: 0, l: 0 };
    l.name = loser.name;
    l.l += 1;
    board[loser.id] = l;
    await env.BOT_KV.put(key, JSON.stringify(board));
  }

  const head = `⚔️ <b>${escapeHtml(me.name)}</b> 🎲 ${a}  VS  🎲 ${b} <b>${escapeHtml(them.name)}</b>`;
  const result = tie
    ? '🤝 Hòa! Không ai được điểm.'
    : `🏆 <b>${escapeHtml(winner.name)}</b> thắng! ${escapeHtml(loser.name)} ngậm ngùi nha.`;
  const spec = {
    title: 'ĐẤU XÚC XẮC',
    headline: tie ? 'HÒA!' : `${winner.name} THẮNG!`,
    left: { name: me.name, value: String(a), avatar: await avatarDataUri(env, me.id) },
    right: { name: them.name, value: String(b), avatar: await avatarDataUri(env, them.id) },
    footer: tie ? ['Hòa nên không ai được điểm'] : [`${winner.name} được +1 điểm`, 'Gõ /duel top xem bảng'],
  };
  return sendBannerOrText(env, msg.chat.id, await bannerStyleOf(), 'versus', spec, `${head}\n${result}`, `${head}\n${result}`);
}

/* ======================================================================
 * BANNER VÀ LÊN CẤP
 * ====================================================================== */

async function bannerStyleOf() {
  return 'brutal';
}

/** Vẽ banner rồi gửi. Nếu lỗi thì gửi chữ dự phòng. */
/** Vẽ banner và gửi ảnh (không có tin tiến trình). Trả về true nếu gửi được ảnh. */
async function renderAndSendBanner(env, chatId, style, kind, spec, caption) {
  let png;
  try {
    png = await renderBannerPng(style, kind, spec);
  } catch (err) {
    console.error('[banner] vẽ lỗi, thử lại không có ảnh đại diện:', err);
    png = await renderBannerPng(style, kind, withoutAvatars(spec));
  }
  const res = await sendPngCard(env, chatId, png, caption);
  if (!res.ok) console.error('[banner] Telegram từ chối ảnh:', res.description);
  return res.ok;
}

async function sendBannerOrText(env, chatId, style, kind, spec, caption, fallback) {
  try {
    const ok = await withProgress(env, chatId, async (set) => {
      await set('🖌️ Đang vẽ ảnh...');
      return renderAndSendBanner(env, chatId, style, kind, spec, caption);
    });
    if (ok) return true;
  } catch (err) {
    console.error('[banner] lỗi:', err);
  }
  await sendHtml(env, chatId, fallback);
  return false;
}

/** Lên cấp khi tổng tin nhắn + 1 là lũy thừa của 2 (cấp = log2(tin + 1)). */
async function maybeLevelUp(env, msg, total) {
  if (!total || (msg.text || '').startsWith('/')) return;
  if (((total + 1) & total) !== 0) return;
  if ((await env.BOT_KV.get(`levelcard:${msg.chat.id}`)) === '0') return;
  const level = Math.log2(total + 1);
  const caption = `🎉 ${mention(msg.from)} lên cấp ${level}!`;
  const spec = {
    title: 'LÊN CẤP',
    headline: `LEVEL ${level}`,
    name: displayName(msg.from),
    avatar: await avatarDataUri(env, msg.from.id),
    lines: [`Đã có ${total} tin nhắn`, 'Tiếp tục quẩy nha!'],
  };
  await sendBannerOrText(env, msg.chat.id, await bannerStyleOf(), 'single', spec, caption, caption);
}

/* ======================================================================
 * MAIL: chỉ chủ bot dùng, trong chat riêng với bot
 * ====================================================================== */

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(10000) });
  if (!res.ok) return null;
  return res.json();
}

/** Lấy mã OTP từ nội dung mail: ưu tiên số đứng sau từ khóa, rồi đến số 6 chữ số, cuối cùng số 4-8 chữ số không phải năm. */
function extractOtp(text) {
  const clean = String(text).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const isYear = (x) => x.length === 4 && /^(19|20)\d\d$/.test(x);
  for (const m of clean.matchAll(/(?:mã|ma|code|otp|verification|verify|xác nhận|xac nhan|pin)[^0-9]{0,40}(\d{4,8})(?!\d)/gi)) {
    if (!isYear(m[1])) return m[1];
  }
  const six = clean.match(/(?<!\d)(\d{6})(?!\d)/);
  if (six) return six[1];
  for (const m of clean.matchAll(/(?<!\d)(\d{4,8})(?!\d)/g)) {
    if (m[1].length === 4 && /^(19|20)\d\d$/.test(m[1])) continue;
    return m[1];
  }
  return null;
}

const MAIL_UA = 'quan-gia-hai-huoc-bot/2.5';

/** Gọi API mail.tm, trả về cả mã HTTP để báo lỗi cụ thể. */
async function mailFetch(url, opts = {}) {
  const headers = { Accept: 'application/json', 'User-Agent': MAIL_UA, ...(opts.headers || {}) };
  if (opts.body) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { ...opts, headers, signal: AbortSignal.timeout(10000) });
  const raw = await res.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data, raw };
}

/** Nội dung thư dạng chữ: bỏ style, script và thẻ HTML. */
function mailPlain(...parts) {
  return parts
    .flat()
    .filter((v) => typeof v === 'string' && v)
    .join(' ')
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Người gửi dạng chữ, dù API trả về chuỗi hay object. */
function senderText(x) {
  if (!x) return '';
  if (typeof x === 'string') return x;
  return String(x.address || x.email || x.name || '');
}

/** Cắt chuỗi theo số ký tự (an toàn với tiếng Việt). */
function cutText(t, n) {
  const a = [...String(t)];
  return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join('');
}

/* ----- Nhà cung cấp mail tạm: mail.tm (ưu tiên), 1secmail (dự phòng) ----- */

const rndLogin = () => Math.random().toString(36).slice(2, 10);

async function createMailTm() {
  const dom = await mailFetch('https://api.mail.tm/domains');
  const domain = dom.data?.['hydra:member']?.[0]?.domain;
  if (!dom.ok || !domain) return { error: `mail.tm lỗi mã ${dom.status}` };
  const address = `${rndLogin()}@${domain}`;
  const password = crypto.randomUUID();
  const acc = await mailFetch('https://api.mail.tm/accounts', { method: 'POST', body: JSON.stringify({ address, password }) });
  if (!acc.ok) return { error: `mail.tm không tạo được hộp thư (mã ${acc.status})` };
  const tok = await mailFetch('https://api.mail.tm/token', { method: 'POST', body: JSON.stringify({ address, password }) });
  if (!tok.ok || !tok.data?.token) return { error: `mail.tm không đăng nhập được (mã ${tok.status})` };
  return { state: { provider: 'mailtm', address, token: tok.data.token } };
}

async function create1Secmail() {
  const r = await mailFetch('https://www.1secmail.com/api/v1/?action=genRandomMailbox&count=1');
  const address = Array.isArray(r.data) ? r.data[0] : null;
  if (!r.ok || !address) return { error: `1secmail lỗi mã ${r.status}` };
  const [login, domain] = address.split('@');
  return { state: { provider: '1secmail', address, login, domain } };
}

async function readOtpMailTm(state) {
  const headers = { Authorization: `Bearer ${state.token}` };
  const list = await mailFetch('https://api.mail.tm/messages', { headers });
  if (!list.ok) return { error: `mail.tm mã ${list.status}` };
  const settled = await Promise.allSettled(
    (list.data?.['hydra:member'] || []).slice(0, 5).map(async (item) => {
      const d = (await mailFetch(`https://api.mail.tm/messages/${item.id}`, { headers })).data || {};
      const html = Array.isArray(d.html) ? d.html.join(' ') : d.html || '';
      return { subject: item.subject || '', from: senderText(item.from), body: mailPlain(d.text, html) };
    })
  );
  return { items: settled.filter((r) => r.status === 'fulfilled').map((r) => r.value) };
}

async function readOtp1Secmail(state) {
  const base = `https://www.1secmail.com/api/v1/?login=${encodeURIComponent(state.login)}&domain=${encodeURIComponent(state.domain)}`;
  const list = await mailFetch(`${base}&action=getMessages`);
  if (!list.ok || !Array.isArray(list.data)) return { error: `1secmail mã ${list.status}` };
  const settled = await Promise.allSettled(
    list.data.slice(0, 5).map(async (m) => {
      const d = (await mailFetch(`${base}&action=readMessage&id=${m.id}`)).data || {};
      return {
        subject: d.subject || m.subject || '',
        from: senderText(d.from || m.from),
        body: mailPlain(d.textBody, d.htmlBody, d.body),
      };
    })
  );
  return { items: settled.filter((r) => r.status === 'fulfilled').map((r) => r.value) };
}

/** Lấy phần dữ liệu chính trong response, bỏ lớp bọc "data" nếu có. */
function unwrapData(x) {
  if (x && typeof x === 'object' && !Array.isArray(x) && x.data && typeof x.data === 'object' && !Array.isArray(x.data)) {
    return x.data;
  }
  return x;
}

/** Tìm mảng thư trong response (nhiều tên trường khác nhau). */
function pickList(x) {
  if (Array.isArray(x)) return x;
  for (const key of ['messages', 'emails', 'items', 'list', 'data']) {
    if (Array.isArray(x?.[key])) return x[key];
    if (Array.isArray(x?.data?.[key])) return x.data[key];
  }
  return [];
}

function tempmailHeaders(env) {
  const token = String(env.TEMPMAIL_TOKEN || '').replace(/^Bearer\s+/i, '');
  return { Accept: 'application/json', Authorization: `Bearer ${token}` };
}

async function createTempmail(env) {
  if (!env.TEMPMAIL_TOKEN) return { error: 'tempmail chưa đặt secret TEMPMAIL_TOKEN' };
  const user = rndLogin();
  const res = await mailFetch('https://tempmail.id.vn/api/email/create', {
    method: 'POST',
    headers: tempmailHeaders(env),
    body: JSON.stringify({ user, domain: 'tempmail.id.vn' }),
  });
  if (!res.ok) return { error: `tempmail lỗi mã ${res.status}: ${res.raw.slice(0, 120)}` };
  const d = unwrapData(res.data) || {};
  const mailId = d.id ?? d.email_id ?? d.mail_id ?? d.mailId;
  if (mailId === undefined || mailId === null) {
    return { error: `tempmail không trả về mã hộp thư: ${res.raw.slice(0, 150)}` };
  }
  const address = d.email ?? d.address ?? `${user}@tempmail.id.vn`;
  return { state: { provider: 'tempmail', address, mailId: String(mailId) } };
}

async function readOtpTempmail(env, state) {
  const headers = tempmailHeaders(env);
  const r = await mailFetch(`https://tempmail.id.vn/api/email/${encodeURIComponent(state.mailId)}`, { headers });
  if (!r.ok) return { error: `tempmail mã ${r.status}` };
  const settled = await Promise.allSettled(
    pickList(r.data).slice(0, 5).map(async (item) => {
      const id = item.id ?? item.message_id ?? item.messageId;
      if (id === undefined || id === null) return null;
      const m = await mailFetch(`https://tempmail.id.vn/api/message/${encodeURIComponent(id)}`, { headers });
      const d = unwrapData(m.data) || {};
      return {
        subject: String(item.subject || d.subject || ''),
        from: senderText(item.from ?? d.from),
        body: mailPlain(d.text, d.body, d.content, d.html),
      };
    })
  );
  return { items: settled.filter((r) => r.status === 'fulfilled' && r.value).map((r) => r.value) };
}

async function runMail(env, msg, args) {
  if (msg.chat.type !== 'private') {
    return reply(env, msg, '📧 Lệnh này chỉ dùng trong chat riêng với bot.');
  }
  const text = String(args || '').trim();
  const key = `mail:${msg.from.id}`;

  if (text === 'new') {
    const cool = Number((await env.BOT_KV.get(`mailcool:${msg.from.id}`)) || 0);
    if (cool > nowSec()) {
      const mins = Math.ceil((cool - nowSec()) / 60);
      return reply(env, msg, `⏳ Bạn cần đợi <b>${mins} phút</b> nữa mới tạo mail tiếp.`);
    }
    const attempts = [];
    let picked = null;
    for (const create of [() => createTempmail(env), createMailTm, create1Secmail]) {
      const r = await create();
      if (r.state) {
        picked = r;
        break;
      }
      attempts.push(r.error);
    }
    if (!picked) {
      return reply(env, msg, `📧 Không tạo được mail tạm. ${attempts.map(escapeHtml).join('; ')}. Thử lại sau vài phút nha.`);
    }
    const st = picked.state;
    await env.BOT_KV.put(key, JSON.stringify(st), { expirationTtl: 600 });
    await env.BOT_KV.put(`mailcool:${msg.from.id}`, String(nowSec() + 900), { expirationTtl: 900 });
    return reply(env, msg, `📧 Địa chỉ tạm: <code>${st.address}</code>\n⏱️ Hiệu lực 10 phút. Đăng ký bằng địa chỉ này rồi gõ <code>/mail otp</code> để lấy mã.`);
  }

  if (text === 'otp' || text === 'inbox') {
    const state = await env.BOT_KV.get(key, 'json');
    if (!state?.address) {
      return reply(env, msg, '📭 Chưa có địa chỉ tạm hoặc đã hết hạn. Gõ <code>/mail new</code> trước.');
    }
    let found;
    if (state.provider === 'tempmail') found = await readOtpTempmail(env, state);
    else if (state.provider === '1secmail') found = await readOtp1Secmail(state);
    else found = await readOtpMailTm(state);
    if (found.error) {
      return reply(env, msg, `📭 Không đọc được hộp thư: ${escapeHtml(found.error)}. Có thể đã hết hạn, gõ <code>/mail new</code> lại.`);
    }
    if (!found.items.length) {
      return reply(env, msg, '📭 Hộp thư đang trống. Đợi vài giây rồi gõ lại <code>/mail otp</code>.');
    }
    const otp = found.items.map((it) => extractOtp(`${it.subject} ${it.body}`)).find(Boolean);
    const head = otp ? `🔑 Mã OTP: <code>${otp}</code>\n\n` : '';
    const mails = found.items
      .map(
        (it) =>
          `📩 <b>${escapeHtml(cutText(it.subject || '(không có tiêu đề)', 80))}</b>\n` +
          `Từ: ${escapeHtml(cutText(it.from || 'không rõ', 60))}\n` +
          `${escapeHtml(cutText(it.body || '(không có nội dung)', 240))}`
      )
      .join('\n\n');
    return reply(env, msg, `${head}📬 <b>Thư trong hộp:</b>\n\n${mails}`);
  }

  return reply(
    env,
    msg,
    '📧 Dùng: <code>/mail new</code> (tạo mail tạm), <code>/mail otp</code> (xem mọi thư và mã OTP).'
  );
}

/* ======================================================================
 * TIỆN ÍCH CHO ẢNH, XÚC XẮC VÀ KHÓA BOT
 * ====================================================================== */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Lệnh vẫn dùng được khi bot khóa cho admin. */
const BOT_OPEN_CMDS = new Set(['help', 'id', 'version', 'start', 'ping']);

async function canUseBot(env, msg, cmd) {
  if (BOT_OPEN_CMDS.has(cmd)) return true;
  if ((await env.BOT_KV.get(`botmode:${msg.chat.id}`)) !== 'admin') return true;
  return isAdmin(env, msg.chat.id, msg.from.id);
}

/** Gửi xúc xắc thật của Telegram (có hoạt ảnh) và trả về các giá trị. */
async function rollDiceSet(env, chatId, count) {
  return Array.from({ length: count }, () => randInt(1, 6));
}

/** Gửi tin tiến trình, cho job cập nhật nội dung, rồi xóa tin đó khi xong. */
async function withProgress(env, chatId, job, initial = '🎨 Đang tạo ảnh...') {
  const pm = await callTg(env, 'sendMessage', { chat_id: chatId, text: initial });
  const pid = pm.result?.message_id;
  const set = async (text) => {
    if (pid) await callTg(env, 'editMessageText', { chat_id: chatId, message_id: pid, text });
  };
  try {
    return await job(set);
  } finally {
    if (pid) await callTg(env, 'deleteMessage', { chat_id: chatId, message_id: pid });
  }
}

/** Bản spec không có ảnh đại diện, dùng khi vẽ lỗi. */
function withoutAvatars(spec) {
  const copy = { ...spec, avatar: null };
  if (spec.left) copy.left = { ...spec.left, avatar: null };
  if (spec.right) copy.right = { ...spec.right, avatar: null };
  return copy;
}

/* ======================================================================
 * TỐI ƯU TẢI: chống trùng update, giới hạn đồng thời
 * ====================================================================== */

const SEEN_UPDATES = new Map();
const DEDUP_TTL_MS = 300000;

/** Trả về true nếu update này đã được xử lý trong 300 giây gần đây. */
function seenUpdate(updateId) {
  if (updateId === undefined || updateId === null) return false;
  const now = Date.now();
  if (SEEN_UPDATES.size > 1000) {
    for (const [id, exp] of SEEN_UPDATES) {
      if (exp < now) SEEN_UPDATES.delete(id);
    }
  }
  if (SEEN_UPDATES.has(updateId)) return true;
  SEEN_UPDATES.set(updateId, now + DEDUP_TTL_MS);
  return false;
}

/** Chạy fn cho từng phần tử với tối đa `limit` việc đồng thời. Lỗi của một việc không dừng các việc khác. */
async function mapLimit(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try {
        await fn(items[i], i);
      } catch (err) {
        console.error('[mapLimit] lỗi:', err);
      }
    }
  });
  await Promise.all(workers);
}

/* ======================================================================
 * CAPTCHA: thành viên mới chọn đúng biểu tượng trong chat riêng với bot
 * ====================================================================== */

const CAPTCHA_SYMBOLS = ['🍎', '🐶', '🚗', '🌟', '🎈', '🔥', '🍕', '⚽', '🎸', '🐱', '🌈', '🎁'];
const CAPTCHA_TTL_SEC = 600;
const CAPTCHA_MAX_WRONG = 5;

/* Mã chat trong link: số âm đổi thành tiền tố n (chỉ dùng A-Z, a-z, 0-9, _ và -) */
const encChat = (id) => (id < 0 ? `n${-id}` : String(id));
const decChat = (t) => (t.startsWith('n') ? -Number(t.slice(1)) : Number(t));

async function captchaOn(env, chatId) {
  return (await env.BOT_KV.get(`captcha:${chatId}`)) === '1';
}

function newChallenge() {
  const pool = [...CAPTCHA_SYMBOLS].sort(() => Math.random() - 0.5);
  const answer = pool[0];
  const options = pool.slice(0, 9).sort(() => Math.random() - 0.5);
  return { answer, options };
}

function captchaText(answer, wrong) {
  const warn = wrong ? `\n❌ Chưa đúng (${wrong}/${CAPTCHA_MAX_WRONG})` : '';
  return withCredit(`🔐 <b>Xác minh</b>\nBấm biểu tượng giống với: <b>${answer}</b>${warn}`);
}

function captchaMarkup(groupChatId, uid, options) {
  const rows = [0, 1, 2].map((r) =>
    options.slice(r * 3, r * 3 + 3).map((sym, c) => ({
      text: sym,
      callback_data: `cp:${encChat(groupChatId)}:${uid}:${r * 3 + c}`,
    }))
  );
  return { inline_keyboard: rows };
}

/** Vào nhóm: câm thành viên mới và gửi nút dẫn sang chat riêng để xác minh. */
async function startCaptcha(env, chat, member) {
  const exists = await env.BOT_DB.prepare(`SELECT 1 AS ok FROM pending_verify WHERE chat_id = ?1 AND user_id = ?2`)
    .bind(chat.id, member.id)
    .first();
  if (exists) return;
  const link = `https://t.me/${env.BOT_USERNAME}?start=cap-${encChat(chat.id)}-${member.id}`;
  const body = withCredit(`🔐 Chào ${mention(member)}! Bấm nút bên dưới để xác minh trong chat riêng với bot, rồi mới được nhắn tin trong nhóm nha.`);
  // Gửi nút trước, chỉ câm khi gửi thành công (tránh câm người dùng mà không có hướng dẫn)
  let res = await callTg(env, 'sendMessage', {
    chat_id: chat.id,
    text: body,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [[{ text: '🔐 Xác minh ngay', url: link }]] },
  });
  if (!res?.ok) {
    console.error('[captcha] gửi nút lỗi, thử gửi link thường:', res?.description);
    res = await callTg(env, 'sendMessage', {
      chat_id: chat.id,
      text: withCredit(`🔐 Chào ${mention(member)}! Xác minh tại: ${link}`),
      parse_mode: 'HTML',
    });
  }
  const gmsg = res?.result?.message_id;
  if (!res?.ok || !gmsg) {
    console.error('[captcha] không gửi được tin xác minh, không câm thành viên');
    return;
  }
  const restrict = await callTg(env, 'restrictChatMember', {
    chat_id: chat.id,
    user_id: member.id,
    permissions: MUTED_PERMS,
    use_independent_chat_permissions: true,
  });
  if (!restrict?.ok) console.error('[captcha] không câm được thành viên:', restrict?.description);
  await env.BOT_DB.prepare(
    `INSERT OR REPLACE INTO pending_verify (chat_id, user_id, message_id, due_at) VALUES (?1, ?2, ?3, ?4)`
  )
    .bind(chat.id, member.id, gmsg, nowSec() + CAPTCHA_TTL_SEC)
    .run();
}

/** Trong chat riêng, khi bấm link /start cap-...: hiện đố mới. */
async function handleCaptchaStart(env, msg) {
  const m = (msg.text || '').match(/^\/start\s+cap-(n?\d+)-(\d+)$/);
  if (!m) return false;
  const chatId = decChat(m[1]);
  const uid = Number(m[2]);
  if (msg.from.id !== uid) {
    await reply(env, msg, '🚫 Link này không dành cho bạn.');
    return true;
  }
  const pend = await env.BOT_DB.prepare(`SELECT message_id FROM pending_verify WHERE chat_id = ?1 AND user_id = ?2`)
    .bind(chatId, uid)
    .first();
  if (!pend) {
    await reply(env, msg, '✅ Bạn đã xác minh rồi, hoặc yêu cầu đã hết hạn. Quay lại nhóm nhé.');
    return true;
  }
  const ch = newChallenge();
  await env.BOT_KV.put(`cap:${chatId}:${uid}`, JSON.stringify({ ...ch, wrong: 0 }), { expirationTtl: CAPTCHA_TTL_SEC });
  await callTg(env, 'sendMessage', {
    chat_id: msg.chat.id,
    text: captchaText(ch.answer, 0),
    parse_mode: 'HTML',
    reply_markup: captchaMarkup(chatId, uid, ch.options),
  });
  return true;
}

async function handleCaptchaCallback(env, cq) {
  const [, chatTok, uidTok, idxTok] = cq.data.split(':');
  const chatId = decChat(chatTok);
  const uid = Number(uidTok);
  const idx = Number(idxTok);
  if (cq.from?.id !== uid) {
    return callTg(env, 'answerCallbackQuery', {
      callback_query_id: cq.id,
      text: 'Đây không phải captcha của bạn 😏',
      show_alert: true,
    });
  }
  const st = await env.BOT_KV.get(`cap:${chatId}:${uid}`, 'json');
  if (!st) {
    return callTg(env, 'answerCallbackQuery', {
      callback_query_id: cq.id,
      text: 'Captcha đã hết hạn. Bấm lại nút xác minh trong nhóm.',
      show_alert: true,
    });
  }
  const at = { chat_id: cq.message.chat.id, message_id: cq.message.message_id };

  if (st.options[idx] === st.answer) {
    await env.BOT_KV.delete(`cap:${chatId}:${uid}`);
    try {
      await unmuteUser(env, chatId, uid);
    } catch (err) {
      console.error('[captcha] gỡ câm lỗi:', err);
    }
    const pend = await env.BOT_DB.prepare(`SELECT message_id FROM pending_verify WHERE chat_id = ?1 AND user_id = ?2`)
      .bind(chatId, uid)
      .first();
    await env.BOT_DB.prepare(`DELETE FROM pending_verify WHERE chat_id = ?1 AND user_id = ?2`).bind(chatId, uid).run();
    if (pend?.message_id) await deleteMsg(env, chatId, pend.message_id);
    await sendHtml(env, chatId, `✅ ${mention(cq.from)} đã xác minh thành công! Chào mừng, nhắn tin thoải mái nha.`);
    await callTg(env, 'editMessageText', {
      ...at,
      text: withCredit('✅ Xác minh thành công! Quay lại nhóm và nhắn tin nha.'),
      parse_mode: 'HTML',
    });
    return callTg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: '✅ Đúng rồi!' });
  }

  const wrong = (st.wrong || 0) + 1;
  if (wrong >= CAPTCHA_MAX_WRONG) {
    await env.BOT_KV.delete(`cap:${chatId}:${uid}`);
    await callTg(env, 'editMessageText', {
      ...at,
      text: withCredit('🚫 Sai quá nhiều lần. Bấm lại nút xác minh trong nhóm để thử lại.'),
      parse_mode: 'HTML',
    });
    return callTg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: '🚫 Hết lượt thử' });
  }
  const ch = newChallenge();
  await env.BOT_KV.put(`cap:${chatId}:${uid}`, JSON.stringify({ ...ch, wrong }), { expirationTtl: CAPTCHA_TTL_SEC });
  await callTg(env, 'editMessageText', {
    ...at,
    text: captchaText(ch.answer, wrong),
    parse_mode: 'HTML',
    reply_markup: captchaMarkup(chatId, uid, ch.options),
  });
  return callTg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: '❌ Chưa đúng, thử lại nha!' });
}

/* ======================================================================
 * SỰ KIỆN CHAT_MEMBER: thành viên vào nhóm (kể cả vào bằng link)
 * ====================================================================== */

async function handleChatMember(env, cm) {
  const chat = cm.chat;
  const user = cm.new_chat_member?.user;
  if (!user || user.is_bot || !['group', 'supergroup'].includes(chat?.type)) return;
  const was = cm.old_chat_member?.status;
  const now = cm.new_chat_member?.status;
  const activeBefore = ['member', 'restricted', 'administrator', 'creator'].includes(was);
  const activeNow = ['member', 'restricted', 'administrator', 'creator'].includes(now);
  if (activeBefore || !activeNow) return;
  await rememberUser(env, chat.id, user);
  if (await captchaOn(env, chat.id)) {
    await startCaptcha(env, chat, user);
  }
}

function slotFromTime(ms) {
  const h = (new Date(ms).getUTCHours() + 7) % 24;
  if (h < 10) return 'morning';
  if (h < 16) return 'noon';
  return 'evening';
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/') {
      return plain('🤖 Quản Gia Hài Hước đang trực 24/7!');
    }

    if (request.method !== 'POST' || (url.pathname !== '/webhook' && url.pathname !== '/')) {
      return plain('Not found', 404);
    }

    if (env.WEBHOOK_SECRET) {
      const header = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
      if (!safeEqual(header, String(env.WEBHOOK_SECRET))) {
        return plain('Unauthorized', 401);
      }
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return plain('OK');
    }
    if (seenUpdate(update?.update_id)) return plain('OK');

    ctx.waitUntil(
      processUpdate(env, update).catch((err) => console.error('[webhook] lỗi xử lý:', err))
    );

    return plain('OK');
  },

  async scheduled(event, env, ctx) {
    if (event.cron === MINUTE_CRON) {
      ctx.waitUntil(runMinuteJobs(env).catch((err) => console.error('[cron] lỗi phút:', err)));
      return;
    }
    if (event.cron === WEEKLY_CRON) {
      ctx.waitUntil(sendWeeklySummary(env).catch((err) => console.error('[cron] lỗi tổng kết:', err)));
      return;
    }
    const slot = CRON_SLOTS[event.cron] || slotFromTime(event.scheduledTime || Date.now());
    ctx.waitUntil(sendScheduledReminders(env, slot).catch((err) => console.error('[cron] lỗi nhắc thời tiết:', err)));
    if (slot === 'morning') {
      ctx.waitUntil(sendBirthdays(env).catch((err) => console.error('[cron] lỗi sinh nhật:', err)));
    }
  },
};
