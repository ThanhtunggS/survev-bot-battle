# Survev Bot Battle

Ứng dụng Desktop (Electron) cho phép bạn bè và người chơi **nạp bot đa ngôn ngữ từ máy cá nhân**, **chia 2–5 phe theo mô hình cây (Phe → Người chơi → Bot)**, **cùng đội cứu nhau (Downed + Revive)** và **xem trực tiếp trận đấu** trên server **botbattle-survev-sourcecode**.

## Chạy nhanh trên Linux
```bash
cd survev-bot-battle
npm install
./MoGame_Linux.sh
```

## Cài đặt trên Windows (`.exe`)
- Tải file `Survev Bot Battle Setup x.y.z.exe` từ GitHub Releases (tự build qua `.github/workflows/build-windows.yml`) và bấm cài đặt như phần mềm Windows thông thường.
- Hoặc tự build:
```bash
npm install
npm run dist:win
```

## Bắt đầu trong 3 bước
1. **Cài đặt** → nhập `Server API URL` (vd `http://127.0.0.1:8000` hoặc IP VPS của host) → bấm **Kiểm tra kết nối**.
2. **Kho Bot** → bấm **Thêm Bot Mới** → chọn thư mục bot (`index.mjs` hoặc `botbattle.json` v1). App sẽ tự chạy máy chủ thử nghiệm WebSocket để kiểm tra tương thích thực tế.
3. **Sảnh Chính** → **Tạo Phòng** (chọn 2–5 phe & giới hạn bot/phe) hoặc nhập **Mã phòng 6 ký tự** để vào cùng bạn bè!

## Tài liệu liên quan
- Chuẩn bot đa ngôn ngữ & hướng dẫn chuyển đổi: [BOT_CONTRACT.md](BOT_CONTRACT.md)
- Tính năng mở rộng dự kiến: [update_potential.md](update_potential.md)
- Triển khai server cloud bằng Docker: xem `DEPLOY_CLOUD.md` trong repo `botbattle-survev-sourcecode`.
