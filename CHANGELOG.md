# Changelog - Quản gia Hài hước

Quy tắc: mỗi lần sửa đổi phải tăng số phiên bản (MAJOR.MINOR.PATCH) và ghi vào đây.
- MAJOR: thay đổi lớn, có thể cần migrate database.
- MINOR: tính năng mới.
- PATCH: sửa lỗi.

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
