/* Gửi mail qua SMTP (Gmail app password). Chạy trong Worker bằng cloudflare:sockets. */
import { connect } from 'cloudflare:sockets';

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin);
}
const b64utf8 = (s) => b64(enc.encode(s));
const encodeWord = (s) => `=?UTF-8?B?${b64utf8(s)}?=`;
const wrap76 = (s) => s.replace(/(.{76})/g, '$1\r\n');

class LineReader {
  constructor(readable) {
    this.reader = readable.getReader();
    this.buf = '';
  }
  async readLine() {
    while (!this.buf.includes('\n')) {
      const { value, done } = await this.reader.read();
      if (done) throw new Error('SMTP: máy chủ đóng kết nối');
      this.buf += dec.decode(value, { stream: true });
    }
    const i = this.buf.indexOf('\n');
    const line = this.buf.slice(0, i).replace(/\r$/, '');
    this.buf = this.buf.slice(i + 1);
    return line;
  }
  async response() {
    const lines = [];
    let code;
    for (;;) {
      const line = await this.readLine();
      lines.push(line);
      code = Number(line.slice(0, 3));
      if (line[3] !== '-') break;
    }
    return { code, text: lines.join(' ') };
  }
}

async function expect(reader, codes, step) {
  const r = await reader.response();
  if (!codes.includes(r.code)) throw new Error(`SMTP lỗi ở bước ${step} (${r.code}): ${r.text.slice(0, 160)}`);
  return r;
}

export async function sendSmtpMail({ user, pass, from, to, subject, body }) {
  const password = String(pass).replace(/\s+/g, '');
  let socket = connect({ hostname: 'smtp.gmail.com', port: 587 }, { secureTransport: 'starttls', allowHalfOpen: false });
  let reader = new LineReader(socket.readable);
  let writer = socket.writable.getWriter();
  const write = (s) => writer.write(enc.encode(s));

  await expect(reader, [220], 'chào');
  await write('EHLO quan-gia-hai-huoc\r\n');
  await expect(reader, [250], 'EHLO');
  await write('STARTTLS\r\n');
  await expect(reader, [220], 'STARTTLS');

  // Phải nhả khóa reader/writer của kết nối thường trước khi nâng lên TLS
  writer.releaseLock();
  reader.reader.releaseLock();
  socket = socket.startTls();
  reader = new LineReader(socket.readable);
  writer = socket.writable.getWriter();
  await write('EHLO quan-gia-hai-huoc\r\n');
  await expect(reader, [250], 'EHLO sau TLS');
  await write('AUTH LOGIN\r\n');
  await expect(reader, [334], 'AUTH');
  await write(`${b64utf8(user)}\r\n`);
  await expect(reader, [334], 'tên đăng nhập');
  await write(`${b64utf8(password)}\r\n`);
  await expect(reader, [235], 'mật khẩu (kiểm tra lại app password)');

  await write(`MAIL FROM:<${from}>\r\n`);
  await expect(reader, [250], 'MAIL FROM');
  await write(`RCPT TO:<${to}>\r\n`);
  await expect(reader, [250, 251], 'RCPT TO');
  await write('DATA\r\n');
  await expect(reader, [354], 'DATA');

  const message = [
    `From: Quản gia Hài hước <${from}>`,
    `To: <${to}>`,
    `Subject: ${encodeWord(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@quan-gia-hai-huoc>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(b64utf8(body)),
  ].join('\r\n');
  await write(`${message}\r\n.\r\n`);
  await expect(reader, [250], 'gửi nội dung');
  await write('QUIT\r\n');
  try {
    writer.releaseLock();
  } catch {}
}
