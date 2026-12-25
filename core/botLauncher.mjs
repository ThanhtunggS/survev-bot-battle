import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export function resolveNodeExecutable() {
    const candidates = [
        process.env.BOTBATTLE_NODE,
        path.join(process.env.HOME || "", ".local", "node-v22", "bin", "node"),
        process.execPath && !process.execPath.toLowerCase().includes("electron") ? process.execPath : null,
        "node",
    ].filter(Boolean);

    for (const c of candidates) {
        if (c === "node") return "node";
        if (fs.existsSync(c)) return c;
    }
    return "node";
}

export function splitCommand(cmd) {
    if (Array.isArray(cmd)) {
        return cmd.map((s) => String(s));
    }
    const str = String(cmd || "").trim();
    if (!str) return [];
    const tokens = [];
    let cur = "";
    let quote = null;
    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (quote) {
            if (ch === quote) {
                quote = null;
            } else if (ch === "\\" && quote === '"' && i + 1 < str.length) {
                cur += str[++i];
            } else {
                cur += ch;
            }
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (/\s/.test(ch)) {
            if (cur) {
                tokens.push(cur);
                cur = "";
            }
        } else {
            cur += ch;
        }
    }
    if (cur) tokens.push(cur);
    return tokens;
}

export function expandPlaceholders(parts, vars) {
    return parts.map((p) =>
        String(p)
            .replaceAll("{ws}", vars.ws || "")
            .replaceAll("{token}", vars.token || "")
            .replaceAll("{name}", vars.name || "")
            .replaceAll("{faction}", String(vars.faction || 1))
            .replaceAll("{count}", String(vars.count || 1)),
    );
}

export function buildSpawnSpec(
    bot,
    { wsUrl, token, name, factionId = 1, count = 1, runtimeSettings = {}, commanderMode = false, botUnitId = "" },
) {
    const cfg = bot.config || {};
    const effectiveTickHz = cfg.tickHz ?? runtimeSettings.defaultTickHz ?? 25;
    const effectiveTouchMove = cfg.touchMove ?? Boolean(runtimeSettings.defaultTouchMove);
    const nodeMaxRamMb = Math.max(128, Math.min(1024, Math.floor(Number(runtimeSettings.nodeMaxRamMb) || 256)));
    const extraArgs = splitCommand(cfg.extraArgs || "");

    const baseEnv = {
        ...process.env,
        ...(bot.env || {}),
        ...(cfg.extraEnv || {}),
        BOTBATTLE_WS_URL: wsUrl,
        BOTBATTLE_JOIN_TOKEN: token,
        BOTBATTLE_BOT_NAME: name,
        BOTBATTLE_FACTION_ID: String(factionId),
        BOTBATTLE_PROTOCOL_VERSION: "1029",
        BOTBATTLE_TICK_HZ: String(effectiveTickHz),
        BOTBATTLE_TOUCH_MOVE: effectiveTouchMove ? "1" : "0",
        BOTBATTLE_COMMANDER: commanderMode ? "1" : "0",
        BOTBATTLE_UNIT_ID: botUnitId || "",
    };

    if (bot.mode === "manifest") {
        const rawParts = splitCommand(bot.command);
        const expanded = expandPlaceholders(rawParts, {
            ws: wsUrl,
            token,
            name,
            faction: factionId,
            count,
        });
        if (expanded.length === 0) {
            throw new Error("Lệnh khởi chạy trong botbattle.json trống.");
        }
        return {
            cmd: expanded[0],
            args: [...expanded.slice(1), ...extraArgs],
            cwd: bot.cwd || path.dirname(bot.entryFile || bot.path),
            env: baseEnv,
        };
    }

    const nodeBin = resolveNodeExecutable();
    const entry = bot.entryFile || (bot.path.endsWith(".mjs") ? bot.path : path.join(bot.path, "index.mjs"));
    const args = [
        `--max-old-space-size=${nodeMaxRamMb}`,
        entry,
        "--ws",
        wsUrl,
        "--token",
        token,
        "--count",
        "1",
        "--name",
        name,
        "--tick-hz",
        String(effectiveTickHz),
        "--no-rejoin",
        "--no-telemetry",
    ];
    if (effectiveTouchMove) args.push("--touch-move");
    if (extraArgs.length) args.push(...extraArgs);

    return {
        cmd: nodeBin,
        args,
        cwd: path.dirname(entry),
        env: baseEnv,
    };
}

export function killProcessTree(child) {
    if (!child || child.exitCode !== null || !child.pid) return;
    if (process.platform === "win32") {
        try {
            spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        } catch {
            try { child.kill(); } catch { /* ignore */ }
        }
        return;
    }
    try {
        process.kill(-child.pid, "SIGTERM");
    } catch {
        try { child.kill("SIGTERM"); } catch { /* ignore */ }
    }
    const timer = setTimeout(() => {
        if (child.exitCode === null) {
            try {
                process.kill(-child.pid, "SIGKILL");
            } catch {
                try { child.kill("SIGKILL"); } catch { /* ignore */ }
            }
        }
    }, 2000);
    if (typeof timer.unref === "function") timer.unref();
}

export class BotLauncher {
    constructor({ onLog = null, onStatus = null } = {}) {
        this.onLog = onLog;
        this.onStatus = onStatus;
        this.active = new Map(); // id -> { pid, label, botId, botUnitId, botName, status, child, startedAt, exitCode }
        this.byUnitId = new Map(); // botUnitId -> entry
        this._stopping = false;
        this._commanderMode = false;
        this._currentPhase = "deployment";
    }

    _log(level, msg) {
        if (this.onLog) {
            try { this.onLog({ level, msg, ts: Date.now() }); } catch { /* ignore */ }
        }
    }

    _emitStatus() {
        if (this.onStatus) {
            try { this.onStatus(this.getStatus()); } catch { /* ignore */ }
        }
    }

    getStatus() {
        const items = [];
        let running = 0;
        let exited = 0;
        let failed = 0;
        for (const entry of this.active.values()) {
            if (entry.status === "running") running++;
            else if (entry.status === "failed") failed++;
            else exited++;
            items.push({
                id: entry.id,
                pid: entry.pid,
                label: entry.label,
                botId: entry.botId,
                botName: entry.botName,
                factionId: entry.factionId,
                status: entry.status,
                exitCode: entry.exitCode,
                startedAt: entry.startedAt,
            });
        }
        return { running, exited, failed, total: items.length, items };
    }

    async launchMatch({ urls = [], tokens = [], botsById = {}, runtimeSettings = {}, staggerMs, battleMode = "normal" }) {
        this.stopAll();
        this._stopping = false;
        this._commanderMode = battleMode === "commander";
        this._currentPhase = "deployment";
        const effectiveStagger = Math.max(
            30,
            Math.min(500, Math.floor(Number(staggerMs ?? runtimeSettings.launchStaggerMs ?? 120))),
        );

        const wsUrl = urls[0];
        if (!wsUrl) {
            this._log("error", "Không có WebSocket URL từ server để khởi chạy bot.");
            return { ok: false, error: "missing_ws_url", launched: 0 };
        }

        let launched = 0;
        const errors = [];

        for (let i = 0; i < tokens.length; i++) {
            if (this._stopping) break;
            const tok = tokens[i];
            const bot = botsById[tok.botSlotId];
            if (!bot) {
                const msg = `Không tìm thấy bot cục bộ cho slot "${tok.label}" (id=${tok.botSlotId}).`;
                this._log("error", msg);
                errors.push(msg);
                continue;
            }

            try {
                const spec = buildSpawnSpec(bot, {
                    wsUrl,
                    token: tok.joinToken,
                    name: tok.label,
                    factionId: tok.factionId,
                    count: 1,
                    runtimeSettings,
                    commanderMode: this._commanderMode,
                    botUnitId: tok.botUnitId || "",
                });

                const child = spawn(spec.cmd, spec.args, {
                    cwd: spec.cwd,
                    env: spec.env,
                    stdio: [this._commanderMode ? "pipe" : "ignore", "pipe", "pipe"],
                    detached: process.platform !== "win32",
                    windowsHide: true,
                });

                if (child.stdin) {
                    child.stdin.on("error", () => {});
                    if (this._commanderMode) {
                        try {
                            child.stdin.write(`${JSON.stringify({ type: "commander_phase", phase: this._currentPhase })}\n`);
                        } catch { /* ignore */ }
                    }
                }

                const entryId = `${tok.botSlotId}_${i}_${Date.now()}`;
                const entry = {
                    id: entryId,
                    pid: child.pid || 0,
                    label: tok.label,
                    botId: bot.id,
                    botUnitId: tok.botUnitId || "",
                    botName: bot.name,
                    factionId: tok.factionId,
                    status: "running",
                    exitCode: null,
                    startedAt: Date.now(),
                    child,
                };
                this.active.set(entryId, entry);
                if (entry.botUnitId) {
                    this.byUnitId.set(entry.botUnitId, entry);
                }
                launched++;

                child.stderr?.on("data", (buf) => {
                    const line = buf.toString("utf8").trim().split("\n").slice(-1)[0];
                    if (line) this._log("warn", `[${tok.label}] ${line.slice(0, 180)}`);
                });

                child.on("error", (err) => {
                    entry.status = "failed";
                    this._log("error", `[${tok.label}] Lỗi chạy tiến trình: ${err.message}`);
                    this._emitStatus();
                });

                child.on("exit", (code) => {
                    entry.exitCode = code;
                    if (entry.status !== "failed") {
                        entry.status = code === 0 || this._stopping ? "exited" : "failed";
                    }
                    if (entry.botUnitId && this.byUnitId.get(entry.botUnitId) === entry) {
                        this.byUnitId.delete(entry.botUnitId);
                    }
                    this._emitStatus();
                });

                this._log("info", `Đã phóng bot ${tok.label} (${bot.name}) → Phe ${tok.factionId} [PID ${child.pid}]`);
                this._emitStatus();

                if (effectiveStagger > 0 && i < tokens.length - 1) {
                    await new Promise((r) => setTimeout(r, effectiveStagger));
                }
            } catch (err) {
                const msg = `[${tok.label}] Không thể khởi chạy: ${err.message}`;
                this._log("error", msg);
                errors.push(msg);
            }
        }

        if (this._commanderMode && !this._stopping && this._currentPhase === "combat") {
            this.sendCommanderPhase("combat");
        }

        return { ok: launched > 0, launched, errors };
    }

    sendCommanderOrder({ unitIds = [], order = null, unitOrders = null } = {}) {
        let sent = 0;
        if (Array.isArray(unitOrders) && unitOrders.length > 0) {
            for (const uo of unitOrders) {
                if (!uo || !uo.botUnitId) continue;
                const entry = this.byUnitId.get(uo.botUnitId);
                if (!entry || entry.status !== "running" || !entry.child || entry.child.exitCode !== null || !entry.child.stdin || entry.child.stdin.destroyed) {
                    continue;
                }
                const line = `${JSON.stringify({
                    type: "commander_order",
                    orderId: uo.orderId,
                    stance: uo.stance,
                    x: uo.x,
                    y: uo.y,
                    radius: uo.radius,
                })}\n`;
                try {
                    entry.child.stdin.write(line);
                    sent++;
                } catch {
                    // ignore broken pipe
                }
            }
            return { sent };
        }
        if (!order || typeof order !== "object") return { sent: 0 };
        const line = `${JSON.stringify({ type: "commander_order", ...order })}\n`;
        const targets = unitIds === "all"
            ? [...this.active.values()]
            : (Array.isArray(unitIds) ? unitIds.map((uid) => this.byUnitId.get(uid)).filter(Boolean) : []);
        for (const entry of targets) {
            if (!entry || entry.status !== "running" || !entry.child || entry.child.exitCode !== null || !entry.child.stdin || entry.child.stdin.destroyed) {
                continue;
            }
            try {
                entry.child.stdin.write(line);
                sent++;
            } catch {
                // ignore broken pipe
            }
        }
        return { sent };
    }

    sendCommanderPhase(phase) {
        const cleanPhase = phase === "deployment" ? "deployment" : "combat";
        this._currentPhase = cleanPhase;
        const line = `${JSON.stringify({ type: "commander_phase", phase: cleanPhase })}\n`;
        let sent = 0;
        for (const entry of this.active.values()) {
            if (!entry || entry.status !== "running" || !entry.child || entry.child.exitCode !== null || !entry.child.stdin || entry.child.stdin.destroyed) {
                continue;
            }
            try {
                entry.child.stdin.write(line);
                sent++;
            } catch {
                // ignore broken pipe
            }
        }
        return { sent };
    }

    stopAll() {
        this._stopping = true;
        this._commanderMode = false;
        let stopped = 0;
        for (const entry of this.active.values()) {
            if (entry.child && entry.child.exitCode === null) {
                killProcessTree(entry.child);
                stopped++;
            }
        }
        if (stopped > 0) {
            this._log("info", `Đã gửi lệnh dừng tới ${stopped} tiến trình bot.`);
        }
        this.active.clear();
        this.byUnitId.clear();
        this._emitStatus();
        return { stopped };
    }
}
