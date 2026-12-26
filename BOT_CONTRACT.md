# Chuẩn Tương Thích Bot — Survev Bot Battle (`BOT_CONTRACT.md`)

**Survev Bot Battle** hỗ trợ **MỌI ngôn ngữ lập trình** (JavaScript/TypeScript, Python, Rust, C++, Go, C#, ...) nhưng kiểm tra **NGHIÊM NGẶT** bằng máy chủ thử nghiệm WebSocket thực tế (`probeServer`).

> **Nguyên tắc:** Hệ thống KHÔNG ép buộc hoặc tự động vá mã nguồn bot không tương thích. Nếu bot không đạt chuẩn, app sẽ **từ chối rõ ràng bằng tiếng Việt** kèm gợi ý chuyển đổi phù hợp.

## 1. Hai cách để bot được nhận diện hợp lệ

### Cách A — Đa ngôn ngữ qua file `botbattle.json` (Khuyến nghị)
Đặt file `botbattle.json` ngay tại thư mục gốc của bot:

```json
{
  "schemaVersion": 1,
  "name": "TenBotCuaBan",
  "language": "python",
  "command": "python3 bot.py --ws {ws} --token {token} --name {name}",
  "cwd": ".",
  "env": {},
  "botRole": "rl"
}
```

Các tham số thay thế được hỗ trợ trong `command`:
- `{ws}`: WebSocket URL của trận đấu (vd `ws://IP:9000/play`)
- `{token}`: `joinToken` duy nhất được cấp riêng cho bot này
- `{name}`: Tên hiển thị của bot trong trận
- `{faction}`: Mã phe (`1..5`)
- `{count}`: Luôn là `1` cho mỗi tiến trình được phóng

Đồng thời ứng dụng luôn truyền thêm biến môi trường:
- `BOTBATTLE_WS_URL`
- `BOTBATTLE_JOIN_TOKEN`
- `BOTBATTLE_BOT_NAME`
- `BOTBATTLE_FACTION_ID`
- `BOTBATTLE_PROTOCOL_VERSION` (`1029`)

### Cách B — Bot Survev JavaScript chuẩn (`index.mjs`)
Tự động được nhận diện nếu thư mục chứa `index.mjs` hỗ trợ `--ws <url>` và `--token <str>` (tương thích sẵn với `survev_AI_NORL`, `survev_AI_RL3`, `survev_AI_RL4`, `survev_AI_RL5`).

## 2. Yêu cầu giao thức bắt buộc (`PROTOCOL_VERSION = 1029`)

Khi **Probe Server** khởi chạy bot, bot PHẢI vượt qua đủ 5 bước trong 8 giây:
1. Kết nối WebSocket thành công tới `{ws}`.
2. Gửi gói binary `JoinMsg` (`MsgType = 1`):
   - `byte 0`: `1` (`MsgType.Join`)
   - `uint32 LE`: `1029` (`PROTOCOL_VERSION`)
   - `ASCII null-terminated`: chính xác chuỗi `joinToken`
   - `ASCII 16 bytes`: `name`
   - `useTouch (1b)`, `isMobile (1b)`, `bot (1b)`, 4×`writeGameType(10b)`, `emotes len (8b)`
3. Nhận được `JoinedMsg (5)`, `MapMsg (10)`, `UpdateMsg (6)` từ server mà không crash.
4. Giải mã tối thiểu frame đầu tiên.
5. Gửi tối thiểu **1 gói `InputMsg` (`MsgType = 3`)** dạng binary (`>= 6 bytes`).

## 3. Ví dụ khung bot tối thiểu (Python / Rust / C++ / Go)

### Python (`websockets` hoặc socket thuần)
```python
import argparse, asyncio, struct, websockets

parser = argparse.ArgumentParser()
parser.add_argument("--ws", required=True)
parser.add_argument("--token", required=True)
parser.add_argument("--name", default="PyBot")
args = parser.parse_args()

# Xem core/probeServer.mjs -> encodeJoinMsg / encodeInputMsg để khớp bit-level 100%!
```

### Rust / C++ / Go
Chỉ cần biên dịch ra binary (`.exe` trên Windows hoặc binary Linux) rồi trỏ `command` trong `botbattle.json` tới `"./my_bot --ws {ws} --token {token} --name {name}"`.

## 4. Chuẩn Nhận Mục Tiêu Chỉ Huy (`BOT_CONTRACT` v2 — Commander & War General)

> **Nguyên tắc công bằng:** Server và ứng dụng **KHÔNG BAO GIỜ lái hộ hay né vật cản thay cho bot**. Khi người chơi ra lệnh (hoặc nhấn phím **`Z`** để dừng lệnh chỉ thị), ứng dụng chỉ **gửi mục tiêu chiến thuật `{stance, x, y, radius}`** xuống `stdin` của bot. Toàn bộ việc tìm đường (navigation), né tường, mở cửa, đập vật cản và quyết định chiến đấu hoàn toàn thuộc năng lực của chính bot đó!

- Bot v1 chưa cài đọc `stdin` vẫn vào trận bình thường (hiển thị nhãn **`AUTO AI`** và tự đánh 100% theo thuật toán gốc).
- Để bot của bạn (Python, C++, Rust, Go, JS...) nhận mục tiêu từ Chỉ huy / War General mà **không cần sửa giao thức Survev v1029**, thêm cờ vào `botbattle.json`:

```json
{
  "schemaVersion": 1,
  "name": "TenBotCommander",
  "language": "python",
  "command": "python3 bot.py --ws {ws} --token {token} --name {name}",
  "commanderControl": "stdin-ndjson-v2",
  "botRole": "rl"
}
```

Khi `BOTBATTLE_COMMANDER=1`, `BotLauncher` mở ống `stdin` và gửi từng dòng JSON (NDJSON):
- Pha trận: `{"type":"commander_phase","phase":"deployment"|"combat"}`
- Lệnh chuột: `{"type":"commander_order","orderId":7,"stance":"attack_move"|"force_march"|"hold"|"free","x":480.5,"y":310.0,"radius":10}`

Ví dụ Python đọc lệnh không chặn vòng lặp game (8 dòng):
```python
import sys, json, threading

current_order = None
def listen_commander():
    global current_order
    for line in sys.stdin:
        msg = json.loads(line)
        if msg.get("type") == "commander_order":
            current_order = None if msg.get("stance") == "free" else msg

threading.Thread(target=listen_commander, daemon=True).start()
```

Các bot dùng `survev_bot_core` (`NORL`, `RL3`, `RL4`, `RL5`) được tự động gắn nhãn **`COMMANDER READY`** nhờ lớp middleware tách biệt `commanderOverlay.mjs` (không sửa thuật toán gốc, tắt hoàn toàn khi không ở chế độ Commander).

## 5. Xử lý lỗi thường gặp
- **Sai phiên bản giao thức:** Cập nhật hằng số `PROTOCOL_VERSION = 1029`.
- **Sai joinToken:** Đọc đúng tham số `{token}` / `BOTBATTLE_JOIN_TOKEN` thay vì tự sinh token.
- **Không kết nối tới Probe Server:** Bỏ hardcode `http://127.0.0.1:8000` / `/api/find_game_v2` khi có tham số `--ws`.
- **Chưa gửi `InputMsg`:** Kiểm tra lỗi đọc `MapMsg` hoặc `UpdateMsg` trong `stderr` hiển thị ở hộp thoại chẩn đoán.
