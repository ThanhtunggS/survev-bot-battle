# Survev Bot Battle

Ứng dụng Desktop (Electron) cho phép người chơi **nạp bot đa ngôn ngữ từ máy cá nhân**, thi đấu **Đấu Hạng Commander Mode** (dàn trận 2 phút, Fog of War theo ống ngắm, điều khiển chuột RTS), **Normal Battle 60 vs 60**, và **Custom Battle 2–5 phe (tối đa 120 bot)** trên server `botbattle-survev-sourcecode`.

---

## Mở Ngay 1-Click trên Windows

Chỉ cần **bấm đúp (double-click)** trực tiếp vào file `.bat` trong thư mục `survev-bot-battle` (lần đầu tự cài Node.js LTS qua `winget` + `npm install`, những lần sau mở ngay tức thì):

| File | Chức năng |
| --- | --- |
| **`MoGame_Windows.bat`** | Mở ngay **Survev Bot Battle** (không hiện cửa sổ console đen). |
| **`MoGame_Va_Server_Windows.bat`** | Tự bật **Server Local** (`botbattle-survev-sourcecode`) rồi mở **Game** cùng lúc. |
| **`MoGame_P2_Windows.bat`** | Mở thêm cửa sổ **người chơi thứ 2** trên cùng 1 máy Windows. |

> **Hoặc cài bằng file `.exe`:** Tải `Survev Bot Battle Setup x.y.z.exe` từ GitHub Releases (tự build qua `.github/workflows/build-windows.yml`).

---

## Mở Ngay (Máy Đã Cài Sẵn — 1 Lệnh Linux)

- **Chỉ mở Game:**
```bash
./MoGame_Linux.sh
```
- **Mở cả Server Local + Game cùng lúc** *(giả sử `botbattle-survev-sourcecode` nằm cùng thư mục cha; tự tắt server khi đóng game)*:
```bash
(cd ../botbattle-survev-sourcecode && PATH="$HOME/.local/node-v22/bin:$PATH" node docker-entrypoint.mjs) & SRV_PID=$!; trap "kill $SRV_PID 2>/dev/null" EXIT; sleep 2 && ./MoGame_Linux.sh
```
- **Chơi 2 người trên cùng 1 máy** (mở thêm cửa sổ thứ 2):
```bash
./MoGame_Linux.sh --user-data-dir=/tmp/survev-p2
```

---

## Cài đặt lần đầu (Máy Trắng Tinh — 1 Lệnh, Ubuntu 22 / 24 / 26 / Debian)

Không cần tự cài Node.js, thư viện đồ họa Electron hay cấu hình AppArmor sandbox. Chạy đúng 1 lệnh này từ máy trắng tinh:

```bash
git clone <URL_REPO_CUA_BAN> survev-bot-battle && cd survev-bot-battle && chmod +x setup_and_run_linux.sh && ./setup_and_run_linux.sh
```

> Nếu đã clone sẵn repo rồi, chỉ cần chạy:
> ```bash
> cd survev-bot-battle && chmod +x setup_and_run_linux.sh && ./setup_and_run_linux.sh
> ```

**Script tự động làm toàn bộ:**
1. Cài đủ thư viện hệ thống & Electron (tự chọn đúng gói `t64` trên Ubuntu 24/26).
2. Tự tải **Node.js v22 LTS** (`x86_64` hoặc `ARM64`) vào `~/.local/node-v22` nếu máy chưa có.
3. Chạy `npm install` và tự xử lý cờ `--no-sandbox` cho Ubuntu 24/26 AppArmor rồi mở game ngay.

- **Chỉ cài đặt chưa mở game:** `./setup_and_run_linux.sh --install-only`
- **Những lần mở game sau:** `./MoGame_Linux.sh`
- **Chơi 2 người trên cùng 1 máy:** mở thêm cửa sổ thứ 2 bằng:
  ```bash
  ./MoGame_Linux.sh --user-data-dir=/tmp/survev-p2
  ```

---

## Cài đặt trên Windows (`.exe`)
- Tải file `Survev Bot Battle Setup x.y.z.exe` từ GitHub Releases (tự build qua `.github/workflows/build-windows.yml`) và bấm cài đặt như phần mềm Windows thông thường.
- Hoặc tự build từ mã nguồn:
```bash
npm install && npm run dist:win
```

---

## Bắt đầu nhanh trong 3 bước
1. **Kết nối Server** (biểu tượng mạng 🌐 / Cài đặt → `Server API URL`) → nhập URL của host (vd `http://127.0.0.1:8000` hoặc IP server Oracle/VPS) → bấm **Kiểm tra kết nối**. *(Nếu muốn tự bật server trên máy Linux, xem README trong repo `botbattle-survev-sourcecode` — cũng chỉ 1 lệnh `./setup_and_run_linux.sh`!)*
2. **Kho Bot** → bấm **Nạp Bot** → chọn thư mục bot (`index.mjs` hoặc `botbattle.json` v1/v2). App tự chạy máy chủ thử nghiệm WebSocket để kiểm định tương thích thực tế và gắn nhãn `COMMANDER READY` / `AUTO AI`.
3. **Sảnh Chính:**
   - **GIAO ĐẤU** → **Đấu Hạng — Commander** (60 vs 60, dàn trận 2 phút, Sương mù chiến tranh theo ống ngắm, điều khiển chuột RTS).
   - **Đấu Thường** → Chọn **Commander**, **Normal Battle**, hoặc **Custom Battle** (2–5 phe, mã phòng 6 ký tự).

## Tài liệu liên quan
- Chuẩn bot đa ngôn ngữ & `BOT_CONTRACT` v2 (stdin NDJSON): [BOT_CONTRACT.md](BOT_CONTRACT.md)
- Tính năng mở rộng dự kiến: [update_potential.md](update_potential.md)
- Triển khai server cloud / 1 lệnh Linux: xem `README.md` và `DEPLOY_CLOUD.md` trong repo `botbattle-survev-sourcecode`.
