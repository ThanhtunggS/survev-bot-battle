#!/usr/bin/env node
// Built-in Standard Bot (survev_freefireaim_extension @ b207a6c "combat update")
// Zero-dependency standalone Node.js bot with Commander/War General stdin-ndjson-v2 support.

import { IntegratedWebSocket } from "./runtime/ws.mjs";
import { WsBotClient } from "./wsBotClient.mjs";

function parseArgs(argv) {
    const opts = {
        ws: process.env.BOTBATTLE_WS_URL || "",
        token: process.env.BOTBATTLE_JOIN_TOKEN || "",
        name: process.env.BOTBATTLE_BOT_NAME || "Standard_Bot",
        count: 1,
        tickHz: Number(process.env.BOTBATTLE_TICK_HZ) || 25,
        touchMove: process.env.BOTBATTLE_TOUCH_MOVE === "1",
        botFlag: false,
        autoRejoin: false,
        verbose: false,
    };

    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const next = () => argv[++i];
        switch (a) {
            case "--ws": opts.ws = next() || ""; break;
            case "--token": opts.token = next() || ""; break;
            case "--name": opts.name = next() || opts.name; break;
            case "--count": opts.count = Math.max(1, Number(next()) || 1); break;
            case "--tick-hz": opts.tickHz = Math.max(5, Math.min(33, Number(next()) || 25)); break;
            case "--touch-move": opts.touchMove = true; break;
            case "--bot-flag": opts.botFlag = true; break;
            case "--no-rejoin": opts.autoRejoin = false; break;
            case "--auto-rejoin": opts.autoRejoin = true; break;
            case "--same-name": break;
            case "--status-interval": next(); break;
            case "--verbose": opts.verbose = true; break;
            default: break;
        }
    }
    return opts;
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (!opts.ws) {
        console.error("[Standard_Bot] Missing --ws <url> parameter.");
        process.exit(1);
    }

    const commanderEnabled = process.env.BOTBATTLE_COMMANDER === "1";
    const unitId = process.env.BOTBATTLE_UNIT_ID || "";

    let shuttingDown = false;
    const bot = new WsBotClient({
        wsUrl: opts.ws,
        joinToken: opts.token,
        name: opts.name,
        botFlag: opts.botFlag,
        touchMove: opts.touchMove,
        tickRateHz: opts.tickHz,
        commanderEnabled,
        unitId,
        createConnection: (url, cOpts) => new IntegratedWebSocket(url, cOpts),
        connectionOpts: { impl: "integrated" },
        onLog: (level, msg) => {
            if (level === "error" || opts.verbose) {
                console.error(`[${opts.name}] ${msg}`);
            }
        },
        onGameOver: () => {
            if (!shuttingDown && !opts.autoRejoin) {
                shuttingDown = true;
                try { bot.dispose(); } catch {}
                process.exit(0);
            }
        },
        onDisconnect: () => {
            if (!shuttingDown && !opts.autoRejoin) {
                shuttingDown = true;
                try { bot.dispose(); } catch {}
                process.exit(0);
            }
        },
    });

    const shutdown = () => {
        if (shuttingDown) return;
        shuttingDown = true;
        try { bot.dispose(); } catch {}
        process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

    try {
        await bot.connect();
        bot.startLoop();
    } catch (err) {
        console.error(`[${opts.name}] Connect failed: ${err?.message || err}`);
        process.exit(1);
    }
}

main();
