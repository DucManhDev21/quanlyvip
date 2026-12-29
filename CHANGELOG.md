# Changelog - Quản gia Hài hước

Quy tắc: mỗi lần sửa đổi phải tăng số phiên bản (MAJOR.MINOR.PATCH) và ghi vào đây.
- MAJOR: thay đổi lớn, có thể cần migrate database.
- MINOR: tính năng mới.
- PATCH: sửa lỗi.

## 2.13.1
- Sửa: captcha gửi nút xác minh trước, chỉ câm thành viên khi gửi nút thành công. Trước đây có thể câm người mới mà không có hướng dẫn.
- Thêm: nếu gửi nút lỗi, bot gửi link xác minh dạng chữ.
- Thêm: ghi log rõ khi không gửi được nút hoặc không câm được (xem trong Observability).

## 2.13.0
- Thêm: captcha xác minh thành viên mới (/captcha on|off, admin). Khi vào nhóm:
  - Thành viên bị câm, bot gửi nút "Xác minh ngay" dẫn sang chat riêng với bot.
  - Trong chat riêng, bot hiện lưới 9 biểu tượng và yêu cầu bấm đúng biểu tượng được chỉ định.
  - Sai thì đổi đố mới, sai 5 lần thì hết lượt, bấm lại nút trong nhóm để thử lại.
  - Đúng thì gỡ câm, xóa tin xác minh trong nhóm và gửi tin "xác minh thành công".
- Lưu ý: chỉ người đã mở chat riêng với bot mới làm được captcha. Link captcha chỉ dùng được cho đúng người vào nhóm.

## 2.12.0
- Đổi: /mail otp (và /mail inbox) hiện mọi thư trong hộp: người gửi, tiêu đề, nội dung rút gọn. Nếu có mã OTP thì hiện mã ở đầu. Hộp trống thì báo trống.
- Đổi: nội dung thư được làm sạch (bỏ HTML, style, script). Nhận được mọi loại thư.
- Gỡ: các dòng trợ giúp còn sót của /mail send, /mail to, /mail confirm.
- Gỡ: kiểu thẻ glass và neon, lệnh /bannerstyle, tùy chọn style của /welcomecard. Chỉ còn brutal.
- Giữ: toàn bộ lệnh, câu thoại, BOT_CREDIT, schema và migrate D1, tên binding.

## 2.11.0
- Thêm: chống trùng update theo update_id, giữ trong 300 giây. Vẫn trả 200 OK ngay.
- Thêm: timeout cho mọi fetch ra ngoài (Telegram 10s, sendPhoto 15s, mail 10s, thời tiết 8s, tải ảnh 5s).
- Thêm: callTg thử lại đúng một lần khi bị 429, chờ tối đa 2 giây theo retry_after.
- Thêm: cache isAdmin 90 giây và cache ảnh đại diện 10 phút, lưu trong bộ nhớ isolate.
- Đổi: đọc OTP mail song song (Promise.allSettled).
- Đổi: nhắc nhở và tổng kết tuần gửi theo lô 6 nhóm đồng thời. Vẫn tự tắt nhắc nhở khi bị kick hoặc chặn.
- Đổi: font dùng chung ở phạm vi module trong assets.js.
- Giữ nguyên: lệnh, câu thoại, BOT_CREDIT, schema và migrate D1, tên binding, các danh sách lệnh.

Lưu ý:
- Cache và chống trùng nằm trong bộ nhớ isolate, không dùng KV. KV gói miễn phí chỉ có 1.000 lần ghi mỗi ngày, không đủ cho mỗi tin nhắn.
- Admin vừa được thêm hoặc gỡ có thể mất tối đa 90 giây mới có hiệu lực.
- STYLES chỉ còn brutal, theo yêu cầu trước đó (không bật lại glass và neon).

## 2.10.0
- Thêm: tempmail.id.vn làm nhà cung cấp mail tạm chính. Dùng các endpoint:
  - POST /api/email/create tạo hộp thư
  - GET /api/email/{mail_id} lấy danh sách thư
  - GET /api/message/{message_id} đọc nội dung thư
- Thêm: secret TEMPMAIL_TOKEN. Có thể ghi kèm hoặc không ghi "Bearer ".
- Giữ: mail.tm và 1secmail làm dự phòng.
- Lưu ý: cấu trúc response chưa được tài liệu xác nhận. Bot đọc linh hoạt các tên trường thường gặp. Nếu không tạo được hộp thư, bot hiện đoạn response để kiểm tra.

## 2.9.0
- Bỏ: gửi mail qua Gmail (SMTP), file smtp.js, các lệnh /mail to, /mail confirm, /mail send.
- Bỏ: các secret OWNER_EMAIL, GMAIL_ADDRESS, GMAIL_APP_PASSWORD (không còn dùng). Có thể xóa khỏi Cloudflare.
- Giữ: mail tạm /mail new và /mail otp, dùng mail.tm và 1secmail dự phòng.
- Chưa làm: tích hợp tempmail.id.vn (cần tài liệu endpoint để viết đúng).

## 2.8.0
- Đổi: chỉ còn kiểu thẻ brutal. /card, thẻ chào mừng, banner đều dùng brutal. Các tên glass và neon bị bỏ qua.
- Thêm: giới hạn hàng đợi vẽ (tối đa 4 ảnh đang chờ). Khi quá đông, bot gửi bản chữ thay vì để người dùng chờ mãi.
- Đổi: gửi mail theo luồng xác minh. Mọi người dùng được gửi, nhưng chỉ tới địa chỉ đã xác minh:
  - /mail to email: bot gửi mã 6 số tới email đó.
  - /mail confirm mã: xác minh địa chỉ.
  - /mail send Tiêu đề | Nội dung: gửi tới địa chỉ đã xác minh, 15 phút/lần.
- Lưu ý: không gửi tới địa chỉ tùy ý, để tránh spam và việc Gmail khóa tài khoản.

## 2.7.1
- Sửa: gửi mail SMTP báo lỗi "WritableStream is currently locked": nhả khóa luồng trước khi nâng lên TLS.
- Thêm: mail tạm dự phòng 1secmail khi mail.tm chặn (lỗi 403 từ Cloudflare Workers). /mail otp tự đọc đúng nhà cung cấp.
- Lưu ý: nếu cả hai nhà cung cấp đều chặn, bot báo lỗi của cả hai.

## 2.7.0
- Khôi phục: ảnh 900px và glass gốc (làm mờ, viền gradient), như bản đầu.
- Sửa: /card chạy các truy vấn thống kê song song, giảm thời gian chờ.
- Thêm: hàng đợi vẽ ảnh, mỗi lần chỉ vẽ một ảnh trong một instance, tránh lỗi bộ nhớ khi nhiều người dùng cùng lúc.
- Thêm: giới hạn 5 giây khi tải ảnh đại diện từ Telegram.
- Lưu ý: ảnh 900px cần Cloudflare Workers Paid. Gói miễn phí không đủ CPU.

## 2.6.1
- Sửa: /card trở lại thẻ đầy đủ như trước: ảnh đại diện, tên, ID, số tin, hạng, cảnh cáo, hoạt động gần nhất.
- Gỡ: ảnh mẫu có sẵn và lệnh /cardprep (không giữ được đủ thông tin).
- Lưu ý: /card và thẻ chào mừng vẽ ảnh riêng cho từng người, cần Cloudflare Workers Paid để chạy ổn định (gói miễn phí giới hạn 10 ms CPU mỗi lượt).
- Giữ: /mail send cho mọi người, luôn gửi về OWNER_EMAIL, mỗi người cách nhau 15 phút.

## 2.6.0
- Đổi: /card dùng ảnh mẫu có sẵn. Mẫu được vẽ một lần, lưu file_id của Telegram, các lần sau chỉ gửi lại kèm thông tin trong chú thích. Phản hồi nhanh hơn nhiều và không còn lỗi ở lần đầu.
- Thêm: /cardprep (admin) để chuẩn bị sẵn mẫu cho cả ba phong cách.
- Lưu ý: ảnh /card không còn ảnh đại diện riêng. Thông tin cá nhân hiển thị trong chú thích.
- Mở: /mail send cho mọi người dùng, luôn gửi về OWNER_EMAIL, mỗi người cách nhau 15 phút.

## 2.5.1
- Bỏ: Resend. /mail send chỉ dùng Gmail app password (SMTP).
- Mail chỉ gửi về OWNER_EMAIL. Secret cần có: OWNER_EMAIL, GMAIL_ADDRESS, GMAIL_APP_PASSWORD.
- Xóa secret RESEND_API_KEY nếu không dùng nữa.

## 2.5.0
- Sửa: /mail new báo rõ lỗi (mã HTTP và bước bị lỗi) thay vì thông báo chung, và gửi kèm User-Agent cho mail.tm.
- Đổi: /mail send gửi thẳng về email chủ bot (OWNER_EMAIL), không còn tham số người nhận. Cú pháp: /mail send Tiêu đề | Nội dung.
- Thêm: gửi mail bằng Gmail app password qua SMTP (file smtp.js). Cần secret OWNER_EMAIL, GMAIL_ADDRESS, GMAIL_APP_PASSWORD. Nếu không có Gmail, bot dùng RESEND_API_KEY.

## 2.4.0
- Đổi: tài xỉu và đấu xúc xắc không dùng hoạt ảnh emoji nữa. Bot gửi "Đang tung xúc xắc...", rồi mới vẽ ảnh kết quả.
- Đổi: tài xỉu gửi ảnh kết quả (ba viên xúc xắc, tổng điểm) trước, sau đó mới báo TÀI hoặc XỈU.
- Mở: /mail new và /mail otp cho mọi người dùng, trong chat riêng với bot. Mỗi người chỉ tạo được mail mới sau 15 phút.
- Giữ: /mail send chỉ dành cho người trong OWNER_IDS, để không bị dùng để gửi spam bằng API key.

## 2.3.1
- Sửa: lấy mã OTP từ mail tạm ưu tiên số đứng sau từ khóa (mã, code, OTP, verify...), bỏ qua năm như 2026.
- Lưu ý: /mail chỉ dùng được trong chat riêng với bot và chỉ cho người trong OWNER_IDS. Cần secret RESEND_API_KEY để dùng /mail send.

## 2.3.0
- Thêm: đấu xúc xắc (/duel) và tài xỉu (/taixiu) dùng xúc xắc thật của Telegram, có hoạt ảnh trước khi có kết quả.
- Thêm: khi tạo ảnh, bot gửi "Đang vẽ ảnh...", cập nhật trạng thái rồi xóa tin đó khi có ảnh.
- Thêm: /botmode admin|all (admin) để chỉ admin dùng lệnh, hoặc mở cho mọi người. Lệnh /help, /id, /version, /ping vẫn dùng được.
- Sửa: lỗi khi vẽ nhiều ảnh liên tiếp (giải phóng bộ nhớ wasm sau mỗi lần vẽ).
- Sửa: nếu vẽ lỗi do ảnh đại diện, bot thử lại không có ảnh đại diện trước khi gửi chữ.
- Tối ưu: thẻ glass nhanh hơn khoảng 2 lần nhờ bỏ viền gradient.
- Lưu ý: đấu xúc xắc đổi từ số 1–100 sang xúc xắc 1–6.

## 2.2.0
- Thêm: banner ảnh (3 phong cách brutal/glass/neon) cho:
  - đấu xúc xắc (`/duel`): hai người, điểm số, người thắng;
  - bảng xếp hạng tổng kết tuần (chủ nhật 9h);
  - thông báo lên cấp khi tổng tin nhắn đạt 1, 3, 7, 15, 31... (cấp = log2(tin+1));
  - sinh nhật (có ảnh đại diện).
- Thêm: /bannerstyle brutal|glass|neon (admin), /levelcard on|off (admin).
- Thêm: /mail (chỉ chủ bot, chat riêng): /mail new và /mail otp để lấy mã từ hộp thư tạm 10 phút; /mail send để gửi mail qua Resend.
- Cần: secret RESEND_API_KEY nếu dùng /mail send.
- Lưu ý: bảng xếp hạng và banner bỏ ảnh đại diện để giảm thời gian xử lý.

## 2.1.0
- Sửa: /unwarn và /unmute áp dụng được cho admin (admin bị bot tự cảnh cáo/mute có thể gỡ).
- Thêm: /card hiển thị ID, @username, tin hôm nay, cảnh cáo, hoạt động gần nhất, hạng trên tổng thành viên.
- Thêm: /version xem phiên bản bot.
- Sửa: /anti admin on áp dụng cho cả chủ nhóm và người quản lý bot (OWNER_IDS).

## 2.0.0
- Thêm: thẻ người chơi và thẻ chào mừng bằng ảnh PNG (3 phong cách: brutal, glass, neon), vẽ bằng @resvg/resvg-wasm.
- Thêm: /welcomecard on|off|style, /card, /duel.
- Đổi: /card mặc định brutal, độ phân giải 600px để giảm thời gian xử lý.
- Cần: chạy migrate_v2.sql, cài package.json, thêm thư mục fonts/.

## 1.x (các bản trước)
- Quản trị: warn, mute, kick, ban, lock, pin, promote/demote, verify nội quy.
- Kiểm duyệt: chống link, chống spam, lọc từ khóa.
- Tiện ích: nối từ, tổng kết tuần, tagall, nhắc việc, sinh nhật, bình chọn, thống kê theo giờ.
- Giải trí: nhiều lệnh trò chơi và tiện ích.
