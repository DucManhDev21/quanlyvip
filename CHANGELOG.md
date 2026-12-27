# Changelog - Quản gia Hài hước

Quy tắc: mỗi lần sửa đổi phải tăng số phiên bản (MAJOR.MINOR.PATCH) và ghi vào đây.
- MAJOR: thay đổi lớn, có thể cần migrate database.
- MINOR: tính năng mới.
- PATCH: sửa lỗi.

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
