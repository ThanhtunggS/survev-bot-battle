const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let mainWindow = null;
let spectateWindow = null;
let registry = null;
let launcher = null;
let validateBotFn = null;
let resolveNodeFn = null;

async function initCore() {
    const coreDir = path.join(__dirname, "..", "core");
    const [regMod, valMod, launchMod] = await Promise.all([
        import(pathToFileURL(path.join(coreDir, "botRegistry.mjs")).href),
        import(pathToFileURL(path.join(coreDir, "botValidator.mjs")).href),
        import(pathToFileURL(path.join(coreDir, "botLauncher.mjs")).href),
    ]);

    const userDataFile = path.join(app.getPath("userData"), "registry.json");
    registry = new regMod.BotRegistry(userDataFile);
    const rawBuiltinDir = path.join(__dirname, "..", "builtin-bots");
    const unpackedBuiltinDir = rawBuiltinDir.replace("app.asar", "app.asar.unpacked");
    registry.ensureBuiltinBots(fs.existsSync(unpackedBuiltinDir) ? unpackedBuiltinDir : rawBuiltinDir);
    validateBotFn = valMod.validateBot;
    resolveNodeFn = launchMod.resolveNodeExecutable;

    launcher = new launchMod.BotLauncher({
        onLog: (entry) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send("bots:log", entry);
            }
        },
        onStatus: (status) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send("bots:status", status);
            }
        },
    });
}

function createMainWindow() {
    mainWindow = new BrowserWindow({
        width: 1360,
        height: 840,
        minWidth: 1100,
        minHeight: 700,
        backgroundColor: "#0b0f19",
        title: "Survev Bot Battle",
        icon: path.join(__dirname, "..", "renderer", "assets", "img", "icon_app.png"),
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, "preload.cjs"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
        },
    });

    mainWindow.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
    mainWindow.on("closed", () => {
        mainWindow = null;
    });
}

function openSpectateWindow(targetUrl) {
    if (spectateWindow && !spectateWindow.isDestroyed()) {
        spectateWindow.loadURL(targetUrl);
        spectateWindow.focus();
        return;
    }
    spectateWindow = new BrowserWindow({
        width: 1280,
        height: 760,
        backgroundColor: "#0b0f19",
        title: "Survev Bot Battle — Xem Trực Tiếp",
        autoHideMenuBar: true,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
        },
    });
    spectateWindow.loadURL(targetUrl);
    spectateWindow.on("closed", () => {
        spectateWindow = null;
    });
}

function registerIpc() {
    ipcMain.handle("dialog:pickBotFolder", async () => {
        const res = await dialog.showOpenDialog(mainWindow, {
            title: "Chọn thư mục bot (chứa botbattle.json hoặc index.mjs)",
            properties: ["openDirectory"],
        });
        return res.canceled || !res.filePaths[0] ? null : res.filePaths[0];
    });

    ipcMain.handle("dialog:pickBotFile", async () => {
        const res = await dialog.showOpenDialog(mainWindow, {
            title: "Chọn file botbattle.json hoặc index.mjs",
            properties: ["openFile"],
            filters: [
                { name: "Bot Contract / Survev JS", extensions: ["json", "mjs", "js", "py", "exe"] },
                { name: "Tất cả file", extensions: ["*"] },
            ],
        });
        return res.canceled || !res.filePaths[0] ? null : res.filePaths[0];
    });

    ipcMain.handle("registry:getAll", () => {
        return {
            ...registry.getAll(),
            nodeRuntime: resolveNodeFn ? resolveNodeFn() : "node",
            platform: process.platform,
        };
    });

    ipcMain.handle("registry:validateAndAdd", async (_evt, inputPath) => {
        const validation = await validateBotFn(inputPath, {
            timeoutMs: 8000,
            onProgress: (step, message) => {
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send("validator:progress", { step, message });
                }
            },
        });
        if (!validation.compatible) {
            return { ok: false, validation };
        }
        const saved = registry.addOrUpdateBot(validation);
        return { ok: saved.ok, bot: saved.bot || null, error: saved.error || null, validation };
    });

    ipcMain.handle("registry:revalidate", async (_evt, botId) => {
        const existing = registry.getBot(botId);
        if (!existing) return { ok: false, error: "Không tìm thấy bot." };
        const validation = await validateBotFn(existing.path, {
            timeoutMs: 8000,
            onProgress: (step, message) => {
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send("validator:progress", { step, message });
                }
            },
        });
        if (!validation.compatible) {
            return { ok: false, validation };
        }
        const saved = registry.addOrUpdateBot(validation);
        return { ok: saved.ok, bot: saved.bot || null, validation };
    });

    ipcMain.handle("dialog:pickAvatarImage", async () => {
        const res = await dialog.showOpenDialog(mainWindow, {
            title: "Chọn ảnh đại diện Chỉ huy (PNG/JPG/WEBP ≤ 250KB)",
            properties: ["openFile"],
            filters: [{ name: "Hình ảnh", extensions: ["png", "jpg", "jpeg", "webp"] }],
        });
        if (res.canceled || !res.filePaths[0]) return { ok: false };
        const filePath = res.filePaths[0];
        const stat = fs.statSync(filePath);
        if (stat.size > 260 * 1024) {
            return { ok: false, error: "Ảnh quá lớn (vui lòng chọn ảnh ≤ 250 KB)." };
        }
        const ext = path.extname(filePath).toLowerCase().replace(".", "");
        const mime = ext === "jpg" ? "jpeg" : ext;
        const b64 = fs.readFileSync(filePath).toString("base64");
        return { ok: true, dataUrl: `data:image/${mime};base64,${b64}` };
    });

    ipcMain.handle("registry:updateBotConfig", (_evt, botId, patch) => {
        return registry.updateBotConfig(botId, patch);
    });

    ipcMain.handle("registry:addFriend", (_evt, friend) => {
        return registry.addFriend(friend);
    });

    ipcMain.handle("registry:removeFriend", (_evt, friendId) => {
        return registry.removeFriend(friendId);
    });

    ipcMain.handle("registry:savePresets", (_evt, presets, activePresetId) => {
        return registry.savePresets(presets, activePresetId);
    });

    ipcMain.handle("registry:recordMatchResult", (_evt, result) => {
        return registry.recordMatchResult(result);
    });

    ipcMain.handle("registry:remove", (_evt, botId) => {
        return registry.removeBot(botId);
    });

    ipcMain.handle("settings:get", () => registry.getSettings());

    ipcMain.handle("settings:save", (_evt, patch) => {
        return registry.saveSettings(patch);
    });

    ipcMain.handle("server:testHealth", async (_evt, serverUrl) => {
        const clean = String(serverUrl || "").trim().replace(/\/+$/, "");
        if (!clean) return { ok: false, error: "Chưa nhập địa chỉ server." };
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        try {
            const res = await fetch(`${clean}/api/botbattle/health`, { signal: controller.signal });
            if (res.status === 404) {
                return {
                    ok: false,
                    error: "HTTP 404: Server tại URL này là Survev thường (thiếu API Bot Battle). Hãy chạy server botbattle-survev-sourcecode hoặc đổi URL.",
                };
            }
            if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
            const data = await res.json();
            return { ok: Boolean(data && data.ok), data };
        } catch (err) {
            return { ok: false, error: err.name === "AbortError" ? "Quá thời gian chờ (4s)" : err.message };
        } finally {
            clearTimeout(timer);
        }
    });

    ipcMain.handle("bots:launchMatch", async (_evt, payload) => {
        const botsById = registry.getBotsMap();
        const runtimeSettings = registry.getSettings().botRuntime || {};
        return await launcher.launchMatch({
            urls: payload?.urls || [],
            tokens: payload?.tokens || [],
            botsById,
            runtimeSettings,
            battleMode: payload?.battleMode || "normal",
        });
    });

    ipcMain.handle("bots:sendCommanderOrder", (_evt, payload) => {
        return launcher.sendCommanderOrder(payload || {});
    });

    ipcMain.handle("bots:sendCommanderPhase", (_evt, phase) => {
        return launcher.sendCommanderPhase(phase);
    });

    ipcMain.handle("bots:stopAll", () => {
        return launcher.stopAll();
    });

    ipcMain.handle("bots:status", () => {
        return launcher.getStatus();
    });

    ipcMain.handle("spectate:open", (_evt, payload) => {
        const settings = registry.getSettings();
        const base = String(payload?.spectateBaseUrl || settings.serverUrl || settings.spectateBaseUrl || "http://127.0.0.1:8000").replace(/\/+$/, "");
        let target = base;
        if (payload?.joinToken && payload?.wsUrl) {
            const params = new URLSearchParams({
                u: Buffer.from(String(payload.wsUrl), "utf8").toString("base64"),
                jt: String(payload.joinToken),
            });
            target = `${base}/?${params.toString()}`;
        }
        openSpectateWindow(target);
        return { ok: true, url: target };
    });

    ipcMain.handle("docs:openContract", () => {
        const docPath = path.join(__dirname, "..", "BOT_CONTRACT.md");
        return shell.openPath(docPath);
    });
}

app.whenReady().then(async () => {
    await initCore();
    registerIpc();
    createMainWindow();

    app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
});

app.on("before-quit", () => {
    if (launcher) launcher.stopAll();
});

app.on("window-all-closed", () => {
    if (launcher) launcher.stopAll();
    if (process.platform !== "darwin") app.quit();
});
