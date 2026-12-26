/**
 * QUẢN GIA HÀI HƯỚC: bot Telegram quản lý nhóm, giải trí và nhắc thời tiết.
 * Chạy trên Cloudflare Workers, một file duy nhất.
 *
 * Bindings: BOT_KV (KV namespace), BOT_DB (D1 database bot-quan-ly).
 * Secrets: BOT_TOKEN, WEBHOOK_SECRET, OWNER_ID (tùy chọn).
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

async function callTg(env, method, body = {}) {
  if (!env.BOT_TOKEN) return { ok: false, description: 'Thiếu BOT_TOKEN' };
  try {
    const res = await fetch(`${TG_API}/bot${env.BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({ ok: false, description: 'Phản hồi không phải JSON' }));
    if (!data.ok) console.warn(`[tg] ${method}: ${data.description}`);
    return data;
  } catch (err) {
    console.error(`[tg] ${method} lỗi mạng:`, err);
    return { ok: false, description: String(err?.message || err) };
  }
}

/** Gửi tin HTML. Nếu Telegram không parse được HTML thì gửi lại dạng chữ thường. */
async function sendHtml(env, chatId, text, extra = {}) {
  const body = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...extra,
  };
  const res = await callTg(env, 'sendMessage', body);
  if (!res.ok && /can't parse entities/i.test(res.description || '')) {
    return callTg(env, 'sendMessage', { ...body, text: stripHtml(text), parse_mode: undefined });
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

/** Kiểm tra creator/administrator. OWNER_ID luôn được coi là admin. */
async function isAdmin(env, chatId, userId) {
  if (env.OWNER_ID && String(userId) === String(env.OWNER_ID)) return true;
  const res = await callTg(env, 'getChatMember', { chat_id: chatId, user_id: userId });
  const status = res.result?.status;
  return Boolean(res.ok && (status === 'creator' || status === 'administrator'));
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
  const replied = msg.reply_to_message?.from;
  if (replied && !replied.is_bot) {
    return { target: { id: replied.id, name: displayName(replied) }, rest: args };
  }

  const text = msg.text || '';
  const entity = (msg.entities || []).find(
    (e) => e.offset > 0 && (e.type === 'text_mention' || e.type === 'mention')
  );

  if (entity) {
    const rest = text.slice(entity.offset + entity.length).trim();
    if (entity.type === 'text_mention' && entity.user) {
      return { target: { id: entity.user.id, name: displayName(entity.user) }, rest };
    }
    const username = text.slice(entity.offset + 1, entity.offset + entity.length);
    const row = await findUserByUsername(env, msg.chat.id, username);
    if (row) return { target: { id: row.user_id, name: row.name }, rest };
    return {
      target: null,
      rest,
      error: `🔎 Mình chưa thấy <b>@${escapeHtml(username)}</b> trong nhóm này. Hãy reply tin nhắn của họ nhé!`,
    };
  }

  const tokens = args.split(/\s+/).filter(Boolean);
  if (tokens[0] && /^\d{5,15}$/.test(tokens[0])) {
    return { target: { id: Number(tokens[0]), name: tokens[0] }, rest: tokens.slice(1).join(' ') };
  }

  return { target: null, rest: args };
}

/* ======================================================================
 * CƠ SỞ DỮ LIỆU (D1 và KV)
 * ====================================================================== */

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
     RETURNING window_count`
  )
    .bind(chatId, user.id, user.name || '', user.username ?? null, t, windowSec)
    .first();
  return row?.window_count ?? 0;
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
    `SELECT user_id, name FROM chat_stats WHERE chat_id = ?1 AND username = ?2 LIMIT 1`
  )
    .bind(chatId, username)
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
      const res = await fetch(`${GEO_URL}?name=${encodeURIComponent(name)}&count=1&language=vi&format=json`);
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
  const res = await fetch(`${FORECAST_URL}?${params.toString()}`);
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

  for (const g of groups) {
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
  }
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

/** Trả về true nếu tin đã bị xử lý và bị xóa. Admin luôn được bỏ qua. */
async function moderate(env, msg, cfg, windowCount) {
  const user = msg.from;
  if (!user || user.is_bot) return false;

  const violation = detectViolation(msg, cfg);
  const spam = cfg.anti_spam && windowCount >= SPAM_LIMIT;
  if (!violation && !spam) return false;

  if (await isAdmin(env, msg.chat.id, user.id)) return false;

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
  'badwords', 'settings', 'promote', 'demote',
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

const UTILITY_COMMANDS = new Set(['id', 'afk', 'rules', 'weather', 'time', 'ping', 'help', 'start']);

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
/promote · thêm admin (chỉ chủ nhóm)
/demote · gỡ admin (chỉ chủ nhóm)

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
/id · xem ID chat và người dùng 🆔
/afk [lý do] · báo bận, bot trả lời hộ khi ai tag bạn 😴
/rules · xem nội quy 📜
/weather [tỉnh/thành] · thời tiết 🌤️
/time · giờ Việt Nam 🕒
/ping · kiểm tra độ trễ 🏓
/help · xem hướng dẫn này 📖`;

/* ======================================================================
 * LỆNH: QUẢN TRỊ
 * ====================================================================== */

async function requireTarget(env, msg, args, usage) {
  const { target, rest, error } = await resolveTarget(env, msg, args);
  if (!target) {
    await reply(env, msg, error || usage);
    return null;
  }
  if (await isAdmin(env, msg.chat.id, target.id)) {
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

async function runAdmin(env, msg, cmd, args) {
  const chatId = msg.chat.id;

  switch (cmd) {
    case 'warn': {
      const t = await requireTarget(env, msg, args, '🎯 Reply tin nhắn hoặc gắn @tên rồi gõ: /warn [lý do]');
      if (!t) return;
      return applyWarn(env, msg, t.user, t.rest || 'Không nêu lý do');
    }

    case 'unwarn': {
      const t = await requireTarget(env, msg, args, '🎯 Reply tin nhắn hoặc gắn @tên rồi gõ: /unwarn');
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
      const t = await requireTarget(env, msg, args, '🎯 Reply hoặc gắn @tên rồi gõ: /unmute');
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
      const [kind, state] = args.toLowerCase().split(/\s+/);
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
      if (!env.OWNER_ID || String(msg.from?.id) !== String(env.OWNER_ID)) {
        return reply(env, msg, '👑 Chỉ chủ nhóm mới được thêm hoặc gỡ admin nha!');
      }
      // Không dùng requireTarget vì lệnh này phải nhận cả admin (để gỡ quyền)
      const { target, error } = await resolveTarget(env, msg, args);
      if (!target) {
        return reply(env, msg, error || '🎯 Reply hoặc gắn @tên rồi gõ: /promote hoặc /demote');
      }
      const promoting = cmd === 'promote';
      await tgOk(
        callTg(env, 'promoteChatMember', {
          chat_id: chatId,
          user_id: target.id,
          ...(promoting ? ADMIN_RIGHTS : NO_RIGHTS),
        }),
        promoting ? 'Thêm admin' : 'Gỡ admin'
      );
      await logMod(env, chatId, target.id, cmd, '');
      return say(
        env,
        msg,
        promoting
          ? `👑 Đã thêm ${mentionById(target.id, target.name)} làm admin!`
          : `🙇 Đã gỡ quyền admin của ${mentionById(target.id, target.name)}.`
      );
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
      const dice = [randInt(1, 6), randInt(1, 6), randInt(1, 6)];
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
      return reply(
        env,
        msg,
        `🎲 ${dice.map((d) => FACES[d - 1]).join(' ')}  =  <b>${total}</b>\n🏁 Kết quả: <b>${result}</b>${line}`
      );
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

async function handleUtility(env, msg, cmd, args) {
  if (!UTILITY_COMMANDS.has(cmd)) return false;
  try {
    await runUtility(env, msg, cmd, args);
  } catch (err) {
    console.error(`[utility] lỗi lệnh /${cmd}:`, err);
    await reply(env, msg, '🛠️ Có lỗi nhỏ, bạn thử lại sau nha!');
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
  const windowCount = await recordActivity(
    env,
    msg.chat.id,
    { id: msg.from.id, name: displayName(msg.from), username: msg.from.username },
    SPAM_WINDOW_SEC
  );

  if (await moderate(env, msg, cfg, windowCount)) return;

  const info = parseCommand(msg.text || '');
  await handleAfk(env, msg, info?.cmd);
  if (info) await dispatch(env, msg, info);
}

async function handlePrivate(env, msg) {
  if (!msg.from || msg.from.is_bot) return;
  const info = parseCommand(msg.text || '');
  if (!info) return say(env, msg, '🤖 Xin chào! Gõ /help để xem mình làm được gì nha.');
  return dispatch(env, msg, info);
}

async function processUpdate(env, update) {
  const msg = update.message;
  if (!msg?.chat) return;
  if (msg.chat.type === 'private') return handlePrivate(env, msg);
  if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') return handleGroup(env, msg);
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

    ctx.waitUntil(
      processUpdate(env, update).catch((err) => console.error('[webhook] lỗi xử lý:', err))
    );

    return plain('OK');
  },

  async scheduled(event, env, ctx) {
    const slot = CRON_SLOTS[event.cron] || slotFromTime(event.scheduledTime || Date.now());
    ctx.waitUntil(
      sendScheduledReminders(env, slot).catch((err) => console.error('[cron] lỗi nhắc nhở:', err))
    );
  },
};
