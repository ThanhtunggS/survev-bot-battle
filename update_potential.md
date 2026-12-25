# Tính năng Dự kiến Mở rộng (`update_potential.md`)

Tài liệu này lưu lại toàn bộ các tính năng nâng cao ở ngoài sảnh và giải đấu được tách riêng khỏi bản MVP để giữ giao diện **Survev Bot Battle** tối giản, trực quan và ổn định trước.

## 1. Setup Bot ngoài sảnh (Kiểu Linh Thú / Bảng Ngọc LMHT / Liên Quân)
- Trang bị ngoại hình (outfit, melee skin, emote wheel, cờ phe) riêng cho từng hồ sơ bot.
- Preset cấu hình chiến thuật gắn theo bot (mức độ hung hãn, ưu tiên vũ khí, tỉ lệ loot/combat).
- Nhóm bot / "Bộ sưu tập Bot" (Deck) để chọn nhanh 1 click khi vào phòng đấu.

## 2. Xếp hạng & Hồ sơ người chơi
- Hệ thống ELO / MMR theo từng Chỉ huy và từng Bot.
- Bảng xếp hạng (Leaderboard) theo mùa giải, lọc theo phe / ngôn ngữ bot / tỉ lệ thắng.
- Thống kê chuyên sâu từng bot: Win%, K/D, sát thương TB, số lần cứu đồng đội, tỉ lệ sống sót cuối trận.

## 3. Lịch sử trận đấu & Xem lại (Replay)
- Lưu lại metadata và timeline diễn biến từng trận.
- Trình phát lại (Replay Viewer) trực quan ngay trong cửa sổ Electron với tua nhanh 1x/2x/4x/8x.

## 4. Thể thức Giải đấu & Cân bằng trận
- Hệ thống **Point Cap** (mỗi bot có chi phí điểm, mỗi phe không được vượt ngân sách).
- Cơ chế **Cấm / Chọn (Pick & Ban)** bot theo lượt giữa các đội trưởng.
- Nhánh đấu **Bo3 / Bo5 / Swiss / Round-Robin** tự động tính điểm.
- Chế độ **Chỉ huy người thật** trực tiếp điều khiển 1 nhân vật vào trận chiến đấu cùng đội hình bot của mình.

## 5. Vận hành & Phân phối
- Auto-updater cho bản cài đặt Windows `.exe` (qua GitHub Releases).
- Kênh chat giọng nói / Ping chiến thuật trong phòng chờ.
- Cloud Matchmaking tự động tìm phòng công khai theo khu vực.

## 6. Tín hiệu bản đồ (Ping) từ Bot
- Hiện đang tạm tắt toàn bộ tín hiệu `EmoteMsg (isPing: true)` từ bot trên server (`performance.disableBotPings: true`) để tránh rối bản đồ/màn Spectate trong trận 60–120 bot và chế độ Commander (chi tiết xem `botbattle-survev-sourcecode/SERVER_NOTES.md`).
- Hướng nâng cấp sau này: lọc thông minh theo chế độ chơi, gộp cụm ping trùng vị trí, hoặc đặt cooldown ping theo từng trung đội.
