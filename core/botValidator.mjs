import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildSpawnSpec, killProcessTree, resolveNodeExecutable, splitCommand } from "./botLauncher.mjs";
import { PROTOCOL_VERSION, startProbeServer } from "./probeServer.mjs";

const DOC_PATH_HINT = "BOT_CONTRACT.md";

function commandExists(bin) {
    if (!bin) return false;
    if (path.isAbsolute(bin) || bin.includes("/") || bin.includes("\\")) {
        return fs.existsSync(bin);
    }
    const exts = process.platform === "win32" ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
    const dirs = (process.env.PATH || "").split(path.delimiter);
    // Also check ~/.local/node-v22/bin when checking node
    if (bin === "node") {
        const localNode = resolveNodeExecutable();
        if (localNode !== "node" && fs.existsSync(localNode)) return true;
    }
    for (const d of dirs) {
        if (!d) continue;
        for (const ext of exts) {
            const full = path.join(d, bin + ext);
            try {
                if (fs.existsSync(full) && fs.statSync(full).isFile()) return true;
            } catch {
                // ignore
            }
        }
    }
    return false;
}

export function buildConversionGuide(reasonCode, languageGuess = "any") {
    const manifestTemplate = {
        schemaVersion: 1,
        name: "MyCustomBot",
        language: languageGuess === "python" ? "python" : languageGuess === "rust" ? "rust" : "custom",
        command:
            languageGuess === "python"
                ? "python3 bot.py --ws {ws} --token {token} --name {name}"
                : "./my_bot --ws {ws} --token {token} --name {name}",
        botRole: "rl",
    };

    const stepsByReason = {
        missing_contract: [
            "Tạo file `botbattle.json` (schemaVersion: 1) trong thư mục gốc của bot.",
            "Trong `command`, dùng các tham số `{ws}`, `{token}`, `{name}`, `{faction}` hoặc đọc biến môi trường `BOTBATTLE_WS_URL`, `BOTBATTLE_JOIN_TOKEN`, `BOTBATTLE_BOT_NAME`.",
            `Kết nối WebSocket tới \`{ws}\`, gửi \`JoinMsg\` (MsgType=1, protocol=${PROTOCOL_VERSION}, joinToken={token}, name={name}).`,
            "Sau khi nhận `JoinedMsg` (5), `MapMsg` (10) và `UpdateMsg` (6), gửi tối thiểu 1 `InputMsg` (MsgType=3) dạng binary.",
        ],
        invalid_manifest: [
            "Kiểm tra JSON hợp lệ trong `botbattle.json` với `schemaVersion: 1`, `name`, `language`, và `command`.",
            "Đảm bảo trình thực thi (vd `python3`, `node`, hoặc file binary đã biên dịch) đã được cài và nằm trong `PATH` hoặc dùng đường dẫn tuyệt đối.",
        ],
        protocol_mismatch: [
            `Cập nhật hằng số \`PROTOCOL_VERSION\` trong bot thành \`${PROTOCOL_VERSION}\` (khớp với server Bot Battle).`,
            "Đảm bảo 4 byte đầu tiên sau MsgType (1) của `JoinMsg` là `uint32 LE = 1029`.",
        ],
        token_mismatch: [
            "Đảm bảo bot gửi chính xác chuỗi `joinToken` nhận từ `--token` / `{token}` / `BOTBATTLE_JOIN_TOKEN`.",
            "Không tự sinh token ngẫu nhiên hoặc bỏ trống `joinToken` khi kết nối trực tiếp bằng `--ws`.",
        ],
        no_ws_connection: [
            "Kiểm tra bot thực sự đọc `--ws` (hoặc `BOTBATTLE_WS_URL`) thay vì cố định URL localhost:8000 / tự gọi `/api/find_game_v2`.",
            "Xem stderr phía trên để biết lỗi runtime/thiếu thư viện của bot.",
        ],
        no_input: [
            "Bot đã vào được trận nhưng chưa gửi `InputMsg` (MsgType=3) hợp lệ.",
            "Kiểm tra vòng lặp giải mã `JoinedMsg` → `MapMsg` → `UpdateMsg` và đảm bảo bot gửi `InputMsg` ngay sau khi nhận frame trạng thái đầu tiên.",
        ],
    };

    return {
        title: "Hướng dẫn chuyển đổi để bot tương thích Survev Bot Battle",
        summary:
            "Hệ thống không ép buộc hoặc tự động sửa mã nguồn bot không tương thích. Dưới đây là các bước cần làm nếu bạn muốn chuyển đổi bot này sang chuẩn Bot Battle v1 (đa ngôn ngữ).",
        steps: stepsByReason[reasonCode] || stepsByReason.missing_contract,
        manifestTemplate: JSON.stringify(manifestTemplate, null, 2),
        docPath: DOC_PATH_HINT,
    };
}

function failResult(base, errors, reasonCode, languageGuess = "any") {
    return {
        ...base,
        compatible: false,
        protocolVersion: PROTOCOL_VERSION,
        errors,
        conversionGuide: buildConversionGuide(reasonCode, languageGuess),
    };
}

function guessLanguage(dirPath) {
    try {
        const files = fs.readdirSync(dirPath);
        if (files.some((f) => f.endsWith(".py"))) return "python";
        if (files.some((f) => f === "Cargo.toml" || f.endsWith(".rs"))) return "rust";
        if (files.some((f) => f.endsWith(".go"))) return "go";
        if (files.some((f) => f.endsWith(".cpp") || f.endsWith(".c") || f === "CMakeLists.txt")) return "cpp";
        if (files.some((f) => f.endsWith(".mjs") || f.endsWith(".js") || f.endsWith(".ts"))) return "javascript";
    } catch {
        // ignore
    }
    return "custom";
}

export async function validateBot(inputPath, opts = {}) {
    const timeoutMs = Number(opts.timeoutMs || 8000);
    const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : () => {};

    const checks = {
        pathExists: false,
        contractDetected: false,
        runtimeAvailable: false,
        wsConnected: false,
        joinReceived: false,
        protocolOk: false,
        tokenMatched: false,
        inputReceived: false,
    };

    const base = {
        inputPath: String(inputPath || ""),
        resolvedPath: "",
        mode: "unknown",
        botName: "",
        language: "unknown",
        entryFile: "",
        command: null,
        cwd: "",
        env: {},
        botRole: "rl",
        commanderReady: false,
        commanderProtocol: "",
        checks,
        stderrTail: "",
        protocolReceived: null,
        inputCount: 0,
    };

    onProgress("struct", "Kiểm tra cấu trúc thư mục và file cấu hình...");

    if (!inputPath || !fs.existsSync(inputPath)) {
        return failResult(base, ["Đường dẫn bot không tồn tại trên máy tính."], "missing_contract");
    }

    const resolvedPath = path.resolve(inputPath);
    base.resolvedPath = resolvedPath;
    checks.pathExists = true;

    const stat = fs.statSync(resolvedPath);
    let manifestPath = null;
    let nativeEntry = null;
    let rootDir = stat.isDirectory() ? resolvedPath : path.dirname(resolvedPath);
    base.cwd = rootDir;

    if (stat.isFile()) {
        const lower = path.basename(resolvedPath).toLowerCase();
        if (lower === "botbattle.json") {
            manifestPath = resolvedPath;
        } else if (lower.endsWith(".mjs")) {
            nativeEntry = resolvedPath;
        } else {
            const langGuess = guessLanguage(rootDir);
            return failResult(
                { ...base, language: langGuess },
                [
                    `File "${path.basename(resolvedPath)}" không phải file manifest "botbattle.json" hoặc file bot Survev chuẩn "index.mjs".`,
                    "Ứng dụng hỗ trợ mọi ngôn ngữ thông qua file khai báo botbattle.json v1.",
                ],
                "missing_contract",
                langGuess,
            );
        }
    } else {
        const mCandidate = path.join(resolvedPath, "botbattle.json");
        const jCandidate = path.join(resolvedPath, "index.mjs");
        if (fs.existsSync(mCandidate)) {
            manifestPath = mCandidate;
        } else if (fs.existsSync(jCandidate)) {
            nativeEntry = jCandidate;
        } else {
            const langGuess = guessLanguage(resolvedPath);
            return failResult(
                { ...base, language: langGuess },
                [
                    "Không tìm thấy file khai báo đa ngôn ngữ `botbattle.json` cũng không có `index.mjs` chuẩn Survev trong thư mục đã chọn.",
                    "Bot hiện tại KHÔNG tương thích với chuẩn Survev Bot Battle v1.",
                ],
                "missing_contract",
                langGuess,
            );
        }
    }

    // Parse & statically validate contract
    if (manifestPath) {
        base.mode = "manifest";
        base.entryFile = manifestPath;
        let manifest;
        try {
            manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        } catch (err) {
            return failResult(
                base,
                [`File botbattle.json lỗi cú pháp JSON: ${err.message}`],
                "invalid_manifest",
            );
        }

        const schemaErrors = [];
        if (manifest.schemaVersion !== 1) {
            schemaErrors.push(`schemaVersion phải bằng 1 (hiện tại: ${JSON.stringify(manifest.schemaVersion)}).`);
        }
        if (typeof manifest.name !== "string" || !manifest.name.trim()) {
            schemaErrors.push("Thiếu trường bắt buộc `name` (chuỗi không rỗng).");
        }
        if (typeof manifest.language !== "string" || !manifest.language.trim()) {
            schemaErrors.push("Thiếu trường bắt buộc `language` (vd: python, javascript, rust, cpp, go).");
        }
        const cmdParts = splitCommand(manifest.command);
        if (cmdParts.length === 0) {
            schemaErrors.push("Thiếu trường bắt buộc `command` (lệnh chạy bot).");
        }

        if (schemaErrors.length > 0) {
            return failResult(base, schemaErrors, "invalid_manifest", String(manifest.language || "custom"));
        }

        checks.contractDetected = true;
        base.botName = manifest.name.trim().slice(0, 28);
        base.language = manifest.language.trim().toLowerCase();
        base.command = manifest.command;
        base.cwd = manifest.cwd ? path.resolve(rootDir, manifest.cwd) : rootDir;
        base.env = manifest.env && typeof manifest.env === "object" ? manifest.env : {};
        base.botRole = manifest.botRole === "norl" ? "norl" : "rl";
        if (manifest.commanderControl === "stdin-ndjson-v2" || manifest.commanderReady === true) {
            base.commanderReady = true;
            base.commanderProtocol = "stdin-ndjson-v2";
        }

        const bin = cmdParts[0];
        const binAbs = path.resolve(base.cwd, bin);
        if (!commandExists(bin) && !fs.existsSync(binAbs)) {
            return failResult(
                base,
                [`Không tìm thấy trình thực thi "${bin}" trong hệ thống (PATH) hoặc trong thư mục bot.`],
                "invalid_manifest",
                base.language,
            );
        }
        checks.runtimeAvailable = true;
    } else {
        base.mode = "native_survev_js";
        base.entryFile = nativeEntry;
        base.botName = path.basename(path.dirname(nativeEntry)).slice(0, 28);
        base.language = "javascript";
        base.cwd = path.dirname(nativeEntry);

        let src = "";
        try {
            src = fs.readFileSync(nativeEntry, "utf8");
        } catch (err) {
            return failResult(base, [`Không đọc được file ${nativeEntry}: ${err.message}`], "missing_contract", "javascript");
        }
        if (!src.includes("--ws") || !src.includes("--token")) {
            return failResult(
                base,
                [
                    `File ${path.basename(nativeEntry)} không hỗ trợ tham số dòng lệnh \`--ws\` và \`--token\`.`,
                    "Bot JS này chưa tương thích với cơ chế cấp token phòng đấu của Survev Bot Battle.",
                ],
                "missing_contract",
                "javascript",
            );
        }
        checks.contractDetected = true;
        // Detect Commander Mode support via shared surv_bot_core runtime (non-invasive CommanderOverlay)
        try {
            const wsClientShim = path.join(base.cwd, "wsBotClient.mjs");
            const shimSrc = fs.existsSync(wsClientShim) ? fs.readFileSync(wsClientShim, "utf8") : "";
            const combined = `${src}\n${shimSrc}`;
            if (
                combined.includes("survev_bot_core")
                || combined.includes("commanderOverlay")
                || combined.includes("BOTBATTLE_COMMANDER")
            ) {
                base.commanderReady = true;
                base.commanderProtocol = "survev_bot_core_v2";
            }
        } catch {
            // ignore
        }
        const nodeBin = resolveNodeExecutable();
        if (!commandExists(nodeBin)) {
            return failResult(base, ["Không tìm thấy Node.js runtime (khuyến nghị Node 22)."], "invalid_manifest", "javascript");
        }
        checks.runtimeAvailable = true;
    }

    // Live ephemeral WebSocket handshake probe
    onProgress("probe", "Mở máy chủ thử nghiệm WebSocket (ephemeral probe)...");
    const probe = await startProbeServer({ timeoutMs });
    let child = null;
    const stderrChunks = [];

    try {
        const spec = buildSpawnSpec(base, {
            wsUrl: probe.wsUrl,
            token: probe.expectedToken,
            name: "ProbeBot",
            factionId: 1,
            count: 1,
        });

        onProgress("handshake", `Chạy thử bot & chờ JoinMsg (protocol v${PROTOCOL_VERSION})...`);
        child = spawn(spec.cmd, spec.args, {
            cwd: spec.cwd,
            env: spec.env,
            stdio: ["ignore", "pipe", "pipe"],
            detached: process.platform !== "win32",
            windowsHide: true,
        });

        child.stderr?.on("data", (buf) => {
            stderrChunks.push(buf.toString("utf8"));
            if (stderrChunks.length > 20) stderrChunks.shift();
        });
        child.stdout?.resume();

        let spawnErr = null;
        child.on("error", (err) => {
            spawnErr = err;
        });

        const res = await probe.waitForResult();
        base.stderrTail = stderrChunks.join("").trim().slice(-600);
        base.protocolReceived = res.protocolReceived;
        base.inputCount = res.inputCount;

        checks.wsConnected = res.wsConnected;
        checks.joinReceived = res.joinReceived;
        checks.protocolOk = res.protocolOk;
        checks.tokenMatched = res.tokenMatched;
        checks.inputReceived = res.inputCount >= 1;

        if (spawnErr) {
            return failResult(
                base,
                [`Không thể khởi chạy tiến trình bot: ${spawnErr.message}`],
                "no_ws_connection",
                base.language,
            );
        }

        if (!res.wsConnected) {
            const errs = [
                `Bot không kết nối tới máy chủ WebSocket thử nghiệm (${probe.wsUrl}) trong ${Math.round(timeoutMs / 1000)} giây.`,
            ];
            if (base.stderrTail) errs.push(`Lỗi tiến trình (stderr): ${base.stderrTail.slice(-220)}`);
            return failResult(base, errs, "no_ws_connection", base.language);
        }

        if (!res.joinReceived) {
            return failResult(
                base,
                ["Bot đã mở WebSocket nhưng không gửi gói JoinMsg (MsgType=1) hợp lệ."],
                "protocol_mismatch",
                base.language,
            );
        }

        onProgress("token", "Xác minh phiên bản giao thức & JoinToken...");
        if (!res.protocolOk) {
            return failResult(
                base,
                [`Sai phiên bản giao thức (bot gửi v${res.protocolReceived}, server yêu cầu v${PROTOCOL_VERSION}).`],
                "protocol_mismatch",
                base.language,
            );
        }

        if (!res.tokenMatched) {
            return failResult(
                base,
                ["Bot không gửi đúng joinToken được cấp qua --token / BOTBATTLE_JOIN_TOKEN."],
                "token_mismatch",
                base.language,
            );
        }

        onProgress("input", "Xác nhận bot phản hồi gói InputMsg...");
        if (res.inputCount < 1) {
            const errs = ["Bot đã vào được phòng thử nghiệm nhưng không gửi gói InputMsg (MsgType=3) nào."];
            if (base.stderrTail) errs.push(`Lỗi tiến trình (stderr): ${base.stderrTail.slice(-220)}`);
            return failResult(base, errs, "no_input", base.language);
        }

        return {
            ...base,
            compatible: true,
            protocolVersion: PROTOCOL_VERSION,
            errors: [],
            conversionGuide: null,
        };
    } finally {
        if (child) killProcessTree(child);
        await probe.stop();
    }
}
