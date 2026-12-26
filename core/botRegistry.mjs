import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const DEFAULT_GRAPHICS = {
    quality: "high",
    particles: true,
    parallax: true,
    transitions: true,
    glassBlur: true,
    lobbyBg: "faction",
};

export const DEFAULT_BOT_RUNTIME = {
    defaultTickHz: 25,
    defaultTouchMove: false,
    nodeMaxRamMb: 256,
    launchStaggerMs: 120,
};

export const DEFAULT_BOT_CONFIG = {
    displayName: "",
    color: "#c89b3c",
    touchMove: null, // null = inherit global default
    tickHz: null, // null = inherit global default
    extraArgs: "",
    extraEnv: {},
};

export const DEFAULT_PRESETS = [
    { id: "p1", name: "Đội hình 1", shares: [] },
    { id: "p2", name: "Đội hình 2", shares: [] },
    { id: "p3", name: "Đội hình 3", shares: [] },
];

// Keybinds matching Survev defaults + BotBattle War General overrides (type: 1=Key, 2=MouseButton, 3=MouseWheel)
export const DEFAULT_KEYBINDS = {
    MoveUp: { type: 1, code: 87 },         // W
    MoveDown: { type: 1, code: 83 },       // S
    MoveLeft: { type: 1, code: 65 },       // A
    MoveRight: { type: 1, code: 68 },      // D
    Fire: { type: 2, code: 0 },            // Left Mouse
    Reload: { type: 1, code: 82 },         // R
    Interact: { type: 1, code: 70 },       // F
    Cancel: { type: 1, code: 88 },         // X
    EquipPrimary: { type: 1, code: 49 },   // 1
    EquipSecondary: { type: 1, code: 50 }, // 2
    EquipMelee: { type: 1, code: 51 },     // 3
    EquipThrowable: { type: 1, code: 52 }, // 4
    EquipLastWeap: { type: 1, code: 81 },  // Q
    StowWeapons: { type: 1, code: 69 },    // E
    SwapWeapSlots: { type: 1, code: 84 },  // T
    EquipNextWeap: { type: 3, code: 1 },   // Wheel Down
    EquipPrevWeap: { type: 3, code: -1 },  // Wheel Up
    UseBandage: { type: 1, code: 55 },     // 7
    UseHealthKit: { type: 1, code: 56 },   // 8
    UseSoda: { type: 1, code: 57 },        // 9
    UsePainkiller: { type: 1, code: 48 },  // 0
    CommandMenu: { type: 2, code: 2 },     // Right Mouse (replaces Survev Emote!)
    TacticalMap: { type: 1, code: 71 },    // G
    CancelOrders: { type: 1, code: 90 },   // Z (keeps native Survev X = Cancel Heal!)
    EmoteMenu: { type: 1, code: 67 },      // C
};

export const DEFAULT_SETTINGS = {
    serverUrl: "http://127.0.0.1:8000",
    spectateBaseUrl: "http://127.0.0.1:3000",
    commanderName: "Chỉ huy",
    commanderId: "",
    avatar: "crest_gold",
    avatarFrame: "gold",
    bio: "Chỉ huy Chiến trường Survev",
    favoriteBotIds: [],
    dismissedBuiltinIds: [],
    friends: [],
    stats: { matches: 0, wins: 0 },
    graphics: { ...DEFAULT_GRAPHICS },
    botRuntime: { ...DEFAULT_BOT_RUNTIME },
    keybinds: { ...DEFAULT_KEYBINDS },
    presets: DEFAULT_PRESETS.map((p) => ({ ...p, shares: [] })),
    activePresetId: "p1",
};

function defaultRegistryPath() {
    const base =
        process.env.APPDATA ||
        (process.platform === "darwin"
            ? path.join(process.env.HOME || ".", "Library", "Application Support")
            : process.env.XDG_CONFIG_HOME || path.join(process.env.HOME || ".", ".config"));
    return path.join(base, "survev-bot-battle", "registry.json");
}

function normalizeSettings(raw = {}) {
    const merged = {
        ...DEFAULT_SETTINGS,
        ...raw,
        graphics: { ...DEFAULT_GRAPHICS, ...(raw.graphics || {}) },
        botRuntime: { ...DEFAULT_BOT_RUNTIME, ...(raw.botRuntime || {}) },
        keybinds: { ...DEFAULT_KEYBINDS, ...(raw.keybinds && typeof raw.keybinds === "object" ? raw.keybinds : {}) },
        stats: { matches: 0, wins: 0, ...(raw.stats || {}) },
        favoriteBotIds: Array.isArray(raw.favoriteBotIds) ? raw.favoriteBotIds.slice(0, 3) : [],
        dismissedBuiltinIds: Array.isArray(raw.dismissedBuiltinIds) ? raw.dismissedBuiltinIds.filter((x) => typeof x === "string") : [],
        friends: Array.isArray(raw.friends) ? raw.friends : [],
        presets: Array.isArray(raw.presets) && raw.presets.length > 0
            ? raw.presets.slice(0, 6).map((p, i) => ({
                id: String(p.id || `p${i + 1}`),
                name: String(p.name || `Đội hình ${i + 1}`).slice(0, 24),
                shares: Array.isArray(p.shares) ? p.shares : [],
            }))
            : DEFAULT_PRESETS.map((p) => ({ ...p, shares: [] })),
    };
    if (!merged.commanderId) {
        merged.commanderId = `cmd_${crypto.randomBytes(6).toString("hex")}`;
    }
    return merged;
}

function normalizeBotRecord(raw) {
    return {
        ...raw,
        commanderReady: Boolean(raw.commanderReady),
        commanderProtocol: String(raw.commanderProtocol || ""),
        config: {
            ...DEFAULT_BOT_CONFIG,
            ...(raw.config || {}),
            extraEnv: raw.config?.extraEnv && typeof raw.config.extraEnv === "object"
                ? { ...raw.config.extraEnv }
                : {},
        },
    };
}

function emptyStore() {
    return {
        version: 2,
        settings: normalizeSettings({}),
        bots: [],
    };
}

export class BotRegistry {
    constructor(filePath = defaultRegistryPath()) {
        this.filePath = filePath;
        this.data = this._load();
    }

    _load() {
        try {
            if (fs.existsSync(this.filePath)) {
                const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
                if (raw && typeof raw === "object") {
                    return {
                        version: 2,
                        settings: normalizeSettings(raw.settings || {}),
                        bots: Array.isArray(raw.bots) ? raw.bots.map(normalizeBotRecord) : [],
                    };
                }
            }
        } catch {
            // corrupted store falls back to fresh store
        }
        return emptyStore();
    }

    _save() {
        const dir = path.dirname(this.filePath);
        fs.mkdirSync(dir, { recursive: true });
        const tmp = `${this.filePath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
        fs.renameSync(tmp, this.filePath);
    }

    getAll() {
        return {
            settings: this.getSettings(),
            bots: this.listBots(),
            filePath: this.filePath,
        };
    }

    listBots() {
        return this.data.bots.map(normalizeBotRecord);
    }

    getBot(id) {
        const found = this.data.bots.find((b) => b.id === id);
        return found ? normalizeBotRecord(found) : null;
    }

    getBotsMap() {
        const map = {};
        for (const b of this.data.bots) {
            map[b.id] = normalizeBotRecord(b);
        }
        return map;
    }

    addOrUpdateBot(validationResult) {
        if (!validationResult || validationResult.compatible !== true) {
            return {
                ok: false,
                error: "Chỉ có thể đăng ký bot đã vượt qua kiểm tra tương thích (protocol v1029).",
            };
        }
        const resolvedPath = path.resolve(validationResult.resolvedPath || validationResult.inputPath || "");
        const existingIdx = this.data.bots.findIndex((b) => path.resolve(b.path) === resolvedPath);
        const existing = existingIdx >= 0 ? normalizeBotRecord(this.data.bots[existingIdx]) : null;
        const now = Date.now();
        const record = {
            id: existing ? existing.id : `bot_${crypto.randomBytes(5).toString("hex")}`,
            name: String(validationResult.botName || path.basename(resolvedPath)).slice(0, 28),
            language: String(validationResult.language || "javascript"),
            mode: String(validationResult.mode || "native_survev_js"),
            path: resolvedPath,
            entryFile: String(validationResult.entryFile || ""),
            command: validationResult.command || null,
            cwd: validationResult.cwd || path.dirname(validationResult.entryFile || resolvedPath),
            env: validationResult.env || {},
            botRole: validationResult.botRole === "norl" ? "norl" : "rl",
            commanderReady: Boolean(validationResult.commanderReady),
            commanderProtocol: String(validationResult.commanderProtocol || ""),
            protocolVersion: Number(validationResult.protocolVersion || 1029),
            lastChecks: validationResult.checks || {},
            config: existing ? existing.config : { ...DEFAULT_BOT_CONFIG, extraEnv: {} },
            verifiedAt: now,
            createdAt: existing ? existing.createdAt : now,
            updatedAt: now,
        };

        if (existingIdx >= 0) {
            this.data.bots[existingIdx] = record;
        } else {
            this.data.bots.push(record);
        }
        this._save();
        return { ok: true, bot: normalizeBotRecord(record) };
    }

    updateBotConfig(botId, patch = {}) {
        const idx = this.data.bots.findIndex((b) => b.id === botId);
        if (idx < 0) return { ok: false, error: "Không tìm thấy bot." };
        const bot = normalizeBotRecord(this.data.bots[idx]);
        const nextCfg = { ...bot.config };
        if (patch.displayName !== undefined) {
            nextCfg.displayName = String(patch.displayName || "").trim().slice(0, 24);
        }
        if (typeof patch.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(patch.color.trim())) {
            nextCfg.color = patch.color.trim();
        }
        if (patch.touchMove === true || patch.touchMove === false || patch.touchMove === null) {
            nextCfg.touchMove = patch.touchMove;
        }
        if (patch.tickHz === null) {
            nextCfg.tickHz = null;
        } else if (patch.tickHz !== undefined) {
            const hz = Math.floor(Number(patch.tickHz));
            if (Number.isFinite(hz)) nextCfg.tickHz = Math.max(5, Math.min(33, hz));
        }
        if (typeof patch.extraArgs === "string") {
            nextCfg.extraArgs = patch.extraArgs.slice(0, 240);
        }
        if (patch.extraEnv && typeof patch.extraEnv === "object") {
            const cleanEnv = {};
            for (const [k, v] of Object.entries(patch.extraEnv)) {
                const key = String(k).trim();
                if (key && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
                    cleanEnv[key] = String(v ?? "").slice(0, 200);
                }
            }
            nextCfg.extraEnv = cleanEnv;
        }
        bot.config = nextCfg;
        bot.updatedAt = Date.now();
        this.data.bots[idx] = bot;
        this._save();
        return { ok: true, bot: normalizeBotRecord(bot) };
    }

    ensureBuiltinBots(builtinRootDir) {
        if (!builtinRootDir) return [];
        const stdDir = path.resolve(builtinRootDir, "standard_bot");
        const stdEntry = path.join(stdDir, "index.mjs");
        if (!fs.existsSync(stdEntry)) return [];

        const BUILTIN_ID = "builtin_standard_bot";
        const existingIdx = this.data.bots.findIndex(
            (b) => b.id === BUILTIN_ID || path.resolve(b.path || "") === stdDir,
        );
        const now = Date.now();

        if (existingIdx >= 0) {
            const cur = normalizeBotRecord(this.data.bots[existingIdx]);
            const pathChanged = cur.path !== stdDir || cur.entryFile !== stdEntry || cur.cwd !== stdDir;
            if (pathChanged || !cur.builtin || !cur.commanderReady) {
                this.data.bots[existingIdx] = {
                    ...cur,
                    builtin: true,
                    path: stdDir,
                    entryFile: stdEntry,
                    cwd: stdDir,
                    botRole: "norl",
                    commanderReady: true,
                    commanderProtocol: "survev_bot_core_v2",
                    updatedAt: now,
                };
                this._save();
            }
            return [normalizeBotRecord(this.data.bots[existingIdx])];
        }

        const dismissed = Array.isArray(this.data.settings.dismissedBuiltinIds)
            ? this.data.settings.dismissedBuiltinIds
            : [];
        // If user deliberately deleted Standard_Bot while keeping other bots, respect their choice;
        // if Armory is empty (0 bots), always provide Standard_Bot so they can play immediately.
        if (dismissed.includes(BUILTIN_ID) && this.data.bots.length > 0) {
            return [];
        }

        const record = {
            id: BUILTIN_ID,
            name: "Standard_Bot",
            builtin: true,
            language: "javascript",
            mode: "native_survev_js",
            path: stdDir,
            entryFile: stdEntry,
            command: null,
            cwd: stdDir,
            env: {},
            botRole: "norl",
            commanderReady: true,
            commanderProtocol: "survev_bot_core_v2",
            protocolVersion: 1029,
            lastChecks: {
                contractDetected: true,
                runtimeAvailable: true,
                wsConnected: true,
                joinProtocolOk: true,
                joinTokenMatched: true,
                inputReceived: true,
            },
            config: {
                ...DEFAULT_BOT_CONFIG,
                displayName: "Standard Bot",
                color: "#38bdf8",
                extraEnv: {},
            },
            verifiedAt: now,
            createdAt: now,
            updatedAt: now,
        };
        this.data.bots.unshift(record);
        this.data.settings.dismissedBuiltinIds = dismissed.filter((x) => x !== BUILTIN_ID);
        this._save();
        return [normalizeBotRecord(record)];
    }

    removeBot(id) {
        const target = this.data.bots.find((b) => b.id === id);
        const before = this.data.bots.length;
        this.data.bots = this.data.bots.filter((b) => b.id !== id);
        if (this.data.bots.length === before) {
            return { ok: false, error: "Không tìm thấy bot để xóa." };
        }
        if (target?.builtin || id === "builtin_standard_bot") {
            const set = new Set(this.data.settings.dismissedBuiltinIds || []);
            set.add(id);
            this.data.settings.dismissedBuiltinIds = [...set];
        }
        this.data.settings.favoriteBotIds = this.data.settings.favoriteBotIds.filter((fid) => fid !== id);
        this._save();
        return { ok: true };
    }

    getSettings() {
        return normalizeSettings(this.data.settings);
    }

    saveSettings(patch = {}) {
        const cur = this.getSettings();
        const next = { ...cur };
        if (typeof patch.serverUrl === "string") {
            next.serverUrl = patch.serverUrl.trim().replace(/\/+$/, "") || DEFAULT_SETTINGS.serverUrl;
        }
        if (typeof patch.spectateBaseUrl === "string") {
            next.spectateBaseUrl = patch.spectateBaseUrl.trim().replace(/\/+$/, "") || DEFAULT_SETTINGS.spectateBaseUrl;
        }
        if (typeof patch.commanderName === "string") {
            const clean = patch.commanderName.trim().slice(0, 24);
            if (clean) next.commanderName = clean;
        }
        if (typeof patch.avatar === "string" && patch.avatar.trim()) {
            const av = patch.avatar.trim();
            if (av.startsWith("data:image/") && av.length > 350000) {
                // ignore oversized image
            } else {
                next.avatar = av;
            }
        }
        if (["gold", "cyan", "crimson", "emerald"].includes(patch.avatarFrame)) {
            next.avatarFrame = patch.avatarFrame;
        }
        if (typeof patch.bio === "string") {
            next.bio = patch.bio.trim().slice(0, 120);
        }
        if (Array.isArray(patch.favoriteBotIds)) {
            next.favoriteBotIds = patch.favoriteBotIds.filter((id) => typeof id === "string").slice(0, 3);
        }
        if (patch.graphics && typeof patch.graphics === "object") {
            next.graphics = { ...cur.graphics, ...patch.graphics };
        }
        if (patch.keybinds && typeof patch.keybinds === "object") {
            next.keybinds = { ...cur.keybinds, ...patch.keybinds };
        }
        if (patch.botRuntime && typeof patch.botRuntime === "object") {
            const r = { ...cur.botRuntime, ...patch.botRuntime };
            r.defaultTickHz = Math.max(5, Math.min(33, Math.floor(Number(r.defaultTickHz) || 25)));
            r.defaultTouchMove = Boolean(r.defaultTouchMove);
            r.nodeMaxRamMb = Math.max(128, Math.min(1024, Math.floor(Number(r.nodeMaxRamMb) || 256)));
            r.launchStaggerMs = Math.max(30, Math.min(500, Math.floor(Number(r.launchStaggerMs) || 120)));
            next.botRuntime = r;
        }
        this.data.settings = normalizeSettings(next);
        this._save();
        return this.getSettings();
    }

    addFriend(friend = {}) {
        const id = String(friend.id || "").trim().slice(0, 64);
        if (!id || id === this.data.settings.commanderId) {
            return { ok: false, error: "Mã ID bạn bè không hợp lệ." };
        }
        const friends = [...this.data.settings.friends];
        const idx = friends.findIndex((f) => f.id === id);
        const rec = {
            id,
            name: String(friend.name || `Chỉ huy ${id.slice(-4)}`).trim().slice(0, 24),
            avatar: String(friend.avatar || "crest_cyan"),
            frame: String(friend.frame || "cyan"),
        };
        if (idx >= 0) friends[idx] = rec;
        else friends.push(rec);
        this.data.settings.friends = friends;
        this._save();
        return { ok: true, friends: [...friends] };
    }

    removeFriend(friendId) {
        this.data.settings.friends = this.data.settings.friends.filter((f) => f.id !== friendId);
        this._save();
        return { ok: true, friends: [...this.data.settings.friends] };
    }

    savePresets(presets, activePresetId) {
        if (Array.isArray(presets)) {
            this.data.settings.presets = presets.slice(0, 6).map((p, i) => ({
                id: String(p.id || `p${i + 1}`),
                name: String(p.name || `Đội hình ${i + 1}`).slice(0, 24),
                shares: Array.isArray(p.shares) ? p.shares : [],
            }));
        }
        if (typeof activePresetId === "string" && activePresetId) {
            this.data.settings.activePresetId = activePresetId;
        }
        this._save();
        return { ok: true, presets: this.getSettings().presets, activePresetId: this.data.settings.activePresetId };
    }

    recordMatchResult({ won = false } = {}) {
        const stats = { matches: 0, wins: 0, ...(this.data.settings.stats || {}) };
        stats.matches += 1;
        if (won) stats.wins += 1;
        this.data.settings.stats = stats;
        this._save();
        return { ...stats };
    }
}
