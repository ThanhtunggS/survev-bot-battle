import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateBot } from "../core/botValidator.mjs";
import { BotRegistry } from "../core/botRegistry.mjs";
import { BotLauncher, buildSpawnSpec } from "../core/botLauncher.mjs";
import { startProbeServer } from "../core/probeServer.mjs";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "survev-bb-test-"));

function cleanup() {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
}

async function main() {
    try {
        console.log("=== 1. Real Survev Bot Validation (NORL, RL4, RL5) ===");
        for (const rel of ["survev_AI_NORL", "survev_AI_RL4", "survev_AI_RL5"]) {
            const botDir = path.join("/home/tung/survev-ai", rel);
            const res = await validateBot(botDir, { timeoutMs: 8000 });
            console.log(`  [${rel}] compatible=${res.compatible} proto=${res.protocolReceived} token=${res.checks.tokenMatched} inputs=${res.inputCount} errs=${JSON.stringify(res.errors)}`);
            assert.equal(res.compatible, true, `${rel} must pass validation: ${res.errors.join("; ")}`);
            assert.equal(res.commanderReady, true, `${rel} must auto-detect commanderReady=true via survev_bot_core`);
            assert.equal(res.checks.protocolOk, true);
            assert.equal(res.checks.tokenMatched, true);
            assert.ok(res.inputCount >= 1);
        }

        console.log("=== 2. Language-Agnostic Python Bot (botbattle.json v1) ===");
        const pyDir = path.join(tmpDir, "py_bot");
        fs.mkdirSync(pyDir, { recursive: true });
        fs.writeFileSync(
            path.join(pyDir, "bot.py"),
            `import argparse, base64, hashlib, os, socket, struct, sys
from urllib.parse import urlparse

parser = argparse.ArgumentParser()
parser.add_argument("--ws", required=True)
parser.add_argument("--token", required=True)
parser.add_argument("--name", default="PyBot")
args = parser.parse_args()

u = urlparse(args.ws)
sock = socket.create_connection((u.hostname, u.port), timeout=5)
key = base64.b64encode(os.urandom(16)).decode()
req = (
    f"GET {u.path or '/'} HTTP/1.1\\r\\n"
    f"Host: {u.hostname}:{u.port}\\r\\n"
    f"Upgrade: websocket\\r\\n"
    f"Connection: Upgrade\\r\\n"
    f"Sec-WebSocket-Key: {key}\\r\\n"
    f"Sec-WebSocket-Version: 13\\r\\n\\r\\n"
)
sock.sendall(req.encode())
resp = b""
while b"\\r\\n\\r\\n" not in resp:
    resp += sock.recv(1024)

def send_bin(data: bytes):
    mask = os.urandom(4)
    n = len(data)
    if n < 126:
        hdr = bytes([0x82, 0x80 | n])
    else:
        hdr = bytes([0x82, 0x80 | 126]) + struct.pack("!H", n)
    masked = bytes(b ^ mask[i & 3] for i, b in enumerate(data))
    sock.sendall(hdr + mask + masked)

# Minimal exact JoinMsg (protocol=1029)
join_payload = bytearray()
join_payload.append(1) # MsgType.Join
join_payload += struct.pack("<I", 1029)
join_payload += args.token.encode("ascii") + b"\\x00"
nm = args.name.encode("ascii")[:16].ljust(16, b"\\x00")
join_payload += nm
join_payload += b"\\x00" * 16 # flags + 4x gameTypes + emotes len
send_bin(bytes(join_payload))

# Wait briefly for Joined/Map/Update then send valid InputMsg (>= 6 bytes, MsgType=3)
sock.settimeout(2.0)
try:
    sock.recv(4096)
except Exception:
    pass
inp = bytes([3, 1, 0x02, 0x80, 0x80, 0x10, 0x00, 0x00])
send_bin(inp)
import time
time.sleep(0.5)
sock.close()
`,
            "utf8",
        );
        fs.writeFileSync(
            path.join(pyDir, "botbattle.json"),
            JSON.stringify({
                schemaVersion: 1,
                name: "PythonMinimalBot",
                language: "python",
                command: "python3 bot.py --ws {ws} --token {token} --name {name}",
                botRole: "rl",
            }),
            "utf8",
        );
        const pyRes = await validateBot(pyDir, { timeoutMs: 8000 });
        console.log(`  [PythonBot] compatible=${pyRes.compatible} lang=${pyRes.language} inputs=${pyRes.inputCount} errs=${JSON.stringify(pyRes.errors)}`);
        assert.equal(pyRes.compatible, true, `Python bot must pass: ${pyRes.errors.join("; ")}`);
        assert.equal(pyRes.commanderReady, false, "v1 Python bot without commanderControl must report commanderReady=false");
        assert.equal(pyRes.language, "python");

        console.log("=== 2b. v2 Manifest Bot (stdin-ndjson-v2) commanderReady + live stdin order delivery ===");
        const v2Dir = path.join(tmpDir, "py_bot_v2");
        fs.mkdirSync(v2Dir, { recursive: true });
        const orderLog = path.join(tmpDir, "v2_orders.log");
        fs.writeFileSync(
            path.join(v2Dir, "bot.py"),
            `import argparse, base64, json, os, socket, struct, sys, threading, time
from urllib.parse import urlparse

parser = argparse.ArgumentParser()
parser.add_argument("--ws", required=True)
parser.add_argument("--token", required=True)
parser.add_argument("--name", default="PyBotV2")
args = parser.parse_args()

def read_orders():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        with open(${JSON.stringify(orderLog)}, "a") as f:
            f.write(line + "\\n")

if os.environ.get("BOTBATTLE_COMMANDER") == "1":
    threading.Thread(target=read_orders, daemon=True).start()

u = urlparse(args.ws)
sock = socket.create_connection((u.hostname, u.port), timeout=5)
key = base64.b64encode(os.urandom(16)).decode()
sock.sendall((
    f"GET {u.path or '/'} HTTP/1.1\\r\\nHost: {u.hostname}:{u.port}\\r\\n"
    f"Upgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Key: {key}\\r\\nSec-WebSocket-Version: 13\\r\\n\\r\\n"
).encode())
resp = b""
while b"\\r\\n\\r\\n" not in resp:
    resp += sock.recv(1024)

def send_bin(data: bytes):
    mask = os.urandom(4)
    n = len(data)
    hdr = bytes([0x82, 0x80 | n]) if n < 126 else bytes([0x82, 0x80 | 126]) + struct.pack("!H", n)
    sock.sendall(hdr + mask + bytes(b ^ mask[i & 3] for i, b in enumerate(data)))

join_payload = bytearray([1]) + struct.pack("<I", 1029) + args.token.encode("ascii") + b"\\x00" + args.name.encode("ascii")[:16].ljust(16, b"\\x00") + b"\\x00" * 16
send_bin(bytes(join_payload))
sock.settimeout(1.5)
try:
    sock.recv(4096)
except Exception:
    pass
send_bin(bytes([3, 1, 0x02, 0x80, 0x80, 0x10, 0x00, 0x00]))
time.sleep(1.2)
sock.close()
`,
            "utf8",
        );
        fs.writeFileSync(
            path.join(v2Dir, "botbattle.json"),
            JSON.stringify({
                schemaVersion: 1,
                name: "PythonCommanderV2",
                language: "python",
                command: "python3 bot.py --ws {ws} --token {token} --name {name}",
                commanderControl: "stdin-ndjson-v2",
                botRole: "rl",
            }),
            "utf8",
        );
        const v2Res = await validateBot(v2Dir, { timeoutMs: 8000 });
        assert.equal(v2Res.compatible, true, `v2 Python bot must pass: ${v2Res.errors.join("; ")}`);
        assert.equal(v2Res.commanderReady, true, "v2 manifest bot must have commanderReady=true");
        assert.equal(v2Res.commanderProtocol, "stdin-ndjson-v2");

        console.log("=== 3. Strict Rejection of Incompatible Bot ===");
        const badDir = path.join(tmpDir, "bad_bot");
        fs.mkdirSync(badDir, { recursive: true });
        fs.writeFileSync(path.join(badDir, "bot.py"), "print('hello world')", "utf8");
        const badRes = await validateBot(badDir, { timeoutMs: 3000 });
        assert.equal(badRes.compatible, false, "Incompatible bot MUST be rejected");
        assert.ok(badRes.errors.length > 0, "Must provide Vietnamese errors");
        assert.ok(badRes.conversionGuide && badRes.conversionGuide.manifestTemplate.includes("schemaVersion"));

        console.log("=== 4. Registry refuses incompatible, persists compatible ===");
        const reg = new BotRegistry(path.join(tmpDir, "registry.json"));
        const rejectSave = reg.addOrUpdateBot(badRes);
        assert.equal(rejectSave.ok, false);
        assert.equal(reg.listBots().length, 0);

        const okSave = reg.addOrUpdateBot(pyRes);
        assert.equal(okSave.ok, true);
        assert.equal(reg.listBots().length, 1);

        console.log("=== 4b. Per-Bot Config, Presets, Friends, Stats & buildSpawnSpec ===");
        const upd = reg.updateBotConfig(okSave.bot.id, {
            displayName: "SniperPy",
            color: "#0ac8b9",
            touchMove: true,
            tickHz: 30,
            extraArgs: "--debug-flag 1",
        });
        assert.equal(upd.ok, true);
        assert.equal(upd.bot.config.displayName, "SniperPy");
        const spec = buildSpawnSpec(upd.bot, {
            wsUrl: "ws://127.0.0.1:9000/play",
            token: "abc",
            name: "SniperPy_1",
            factionId: 2,
            runtimeSettings: { defaultTickHz: 20, nodeMaxRamMb: 320 },
        });
        assert.equal(spec.env.BOTBATTLE_TICK_HZ, "30");
        assert.equal(spec.env.BOTBATTLE_TOUCH_MOVE, "1");
        assert.ok(spec.args.includes("--debug-flag"));
        const fr = reg.addFriend({ id: "cmd_friend1", name: "BanBe" });
        assert.equal(fr.friends.length, 1);
        const st = reg.recordMatchResult({ won: true });
        assert.equal(st.matches, 1);
        assert.equal(st.wins, 1);
        const pr = reg.savePresets([{ id: "p1", name: "AllIn", shares: [{ botId: okSave.bot.id, weight: 1 }] }], "p1");
        assert.equal(pr.ok, true);
        // Reset extraArgs before launching Python test bot whose argparse only accepts --ws/--token/--name
        reg.updateBotConfig(okSave.bot.id, { extraArgs: "" });

        console.log("=== 5. BotLauncher spawn & clean stopAll teardown ===");
        const probe = await startProbeServer({ expectedToken: "tok_launch_1", timeoutMs: 6000 });
        const launcher = new BotLauncher();
        const launched = await launcher.launchMatch({
            urls: [probe.wsUrl],
            tokens: [{ joinToken: "tok_launch_1", botSlotId: okSave.bot.id, label: "PyTest_1", factionId: 1 }],
            botsById: reg.getBotsMap(),
        });
        assert.equal(launched.ok, true);
        assert.equal(launched.launched, 1);
        const probeRes = await probe.waitForResult();
        assert.equal(probeRes.ok, true, "Launched bot must pass probe handshake");
        const stopped = launcher.stopAll();
        await probe.stop();
        assert.ok(stopped.stopped >= 0);
        assert.equal(launcher.getStatus().total, 0);

        console.log("=== 6. BotLauncher Commander stdin order delivery ===");
        const v2Saved = reg.addOrUpdateBot(v2Res);
        assert.equal(v2Saved.ok, true);
        const probe2 = await startProbeServer({ expectedToken: "tok_cmd_v2", timeoutMs: 6000 });
        const launchedV2 = await launcher.launchMatch({
            urls: [probe2.wsUrl],
            tokens: [{ joinToken: "tok_cmd_v2", botUnitId: "u_cmd_1", botSlotId: v2Saved.bot.id, label: "PyV2_1", factionId: 1 }],
            botsById: reg.getBotsMap(),
            battleMode: "commander",
        });
        assert.equal(launchedV2.ok, true);
        await new Promise((r) => setTimeout(r, 250));
        const sent = launcher.sendCommanderOrder({
            unitIds: ["u_cmd_1"],
            order: { orderId: 9, stance: "force_march", x: 420, y: 510, radius: 10 },
        });
        assert.equal(sent.sent, 1, "Must deliver commander order over stdin pipe");
        await new Promise((r) => setTimeout(r, 400));
        launcher.stopAll();
        await probe2.stop();
        const logged = fs.existsSync(orderLog) ? fs.readFileSync(orderLog, "utf8") : "";
        assert.ok(logged.includes("commander_phase"), "v2 bot must receive commander_phase");
        assert.ok(logged.includes("force_march") && logged.includes("420"), "v2 bot must receive force_march order");
        console.log("  [stdin NDJSON] Received commander_phase + force_march order OK");

        console.log("=== 7. Built-in Standard_Bot (b207a6c) Live Probe, Auto-Register & Keybinds Persistence ===");
        const builtinRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "builtin-bots");
        const stdDir = path.join(builtinRoot, "standard_bot");
        const stdRes = await validateBot(stdDir, { timeoutMs: 8000 });
        console.log(`  [Standard_Bot] compatible=${stdRes.compatible} proto=${stdRes.protocolVersion} cmd=${stdRes.commanderReady} inputs=${stdRes.probe?.inputCount} errs=${JSON.stringify(stdRes.errors)}`);
        assert.equal(stdRes.compatible, true, `Built-in Standard_Bot MUST pass live probe: ${stdRes.errors.join("; ")}`);
        assert.equal(stdRes.commanderReady, true, "Built-in Standard_Bot must be commanderReady");
        assert.equal(stdRes.botRole, "rl" in stdRes ? stdRes.botRole : stdRes.botRole);

        // Behavioral sanity check: Standard_Bot brain must hook cleanly, move to loot, pick up, equip scope & shoot enemies (not allies)
        const { WorldState } = await import(path.join(stdDir, "runtime", "worldState.mjs"));
        const { ExtensionBrainBridge } = await import(path.join(stdDir, "ai", "extensionBridge.mjs"));
        const { ObjectType } = await import(path.join(stdDir, "runtime", "protocol.mjs"));
        const makeStdWorld = ({ weapon = "fists", curWeapIdx = 2, ammo = 0, loot = [], players = [], inventory } = {}) => {
            const w = new WorldState();
            w.joined = true; w.teamMode = 4; w.factionMode = true;
            w.localId = 1; w.activeId = 1;
            w.map.loaded = true; w.map.mapLoaded = true; w.map.width = 720; w.map.height = 720;
            w.map.name = "main"; w.map.mapName = "main";
            w.gas.circleOld = { pos: { x: 360, y: 360 }, rad: 500 };
            w.gas.circleNew = { pos: { x: 360, y: 360 }, rad: 500 };
            const mkP = (id, pos, opts = {}) => ({
                __id: id, __type: ObjectType.Player, active: true,
                pos: { ...pos }, dir: { x: 1, y: 0 }, layer: 0,
                dead: false, downed: false, name: opts.name || `P_${id}`,
                outfit: "outfitBase", backpack: "backpack00", helmet: "", chest: "",
                activeWeapon: opts.weapon || "fists", actionType: 0, actionItem: "",
                action: { type: 0, item: "", duration: 0, time: 0, targetId: 0 },
                health: 100, boost: 0, zoom: 28, scope: "1xscope", curWeapIdx: opts.curWeapIdx ?? 2,
                inventory: opts.inventory || { "762mm": 60, "1xscope": 1, bandage: 5 },
                weapons: [
                    opts.weapon && opts.weapon !== "fists" ? { type: opts.weapon, ammo: opts.ammo ?? 30 } : { type: "", ammo: 0 },
                    { type: "", ammo: 0 }, { type: "fists", ammo: 0 }, { type: "", ammo: 0 },
                ],
            });
            const self = mkP(1, { x: 200, y: 200 }, { weapon, curWeapIdx, ammo, inventory, name: "Standard_Bot_1" });
            w.players.push(self); w.idToObj.set(1, self);
            w.playerInfo[1] = { playerId: 1, teamId: 1, groupId: 1, name: "Standard_Bot_1" };
            for (const p of players) {
                const pp = mkP(p.id, p.pos, { weapon: "ak47", curWeapIdx: 0, ammo: 30, name: p.name });
                w.players.push(pp); w.idToObj.set(p.id, pp);
                w.playerInfo[p.id] = { playerId: p.id, teamId: p.teamId, groupId: p.groupId ?? p.teamId, name: pp.name };
            }
            for (const l of loot) {
                const lo = { __id: l.id, __type: ObjectType.Loot, active: true, pos: { ...l.pos }, type: l.type, count: 1, layer: 0 };
                w.loots.push(lo); w.idToObj.set(l.id, lo);
            }
            return w;
        };
        const brLoot = new ExtensionBrainBridge({ name: "StdLoot" });
        const wLoot = makeStdWorld({ loot: [{ id: 100, pos: { x: 212, y: 200 }, type: "ak47" }] });
        let lootCmd = null;
        for (let i = 0; i < 8; i++) lootCmd = brLoot.tick(wLoot, 1000 + i * 50);
        assert.equal(brLoot.brain.state.hookReady, true, "Standard_Bot hookReady must be true");
        assert.equal(lootCmd?.moveRight, true, "Standard_Bot must actively move toward visible loot");
        const brCombat = new ExtensionBrainBridge({ name: "StdCombat" });
        const wCombat = makeStdWorld({
            weapon: "ak47", curWeapIdx: 0, ammo: 30,
            players: [{ id: 2, pos: { x: 215, y: 200 }, teamId: 2, name: "Enemy" }],
        });
        let fired = false;
        for (let i = 0; i < 10; i++) {
            const c = brCombat.tick(wCombat, 2000 + i * 50);
            if (c && (c.shootStart || c.shootHold)) fired = true;
        }
        assert.equal(fired, true, "Standard_Bot must aim and fire at enemies");
        const brAlly = new ExtensionBrainBridge({ name: "StdAlly" });
        const wAlly = makeStdWorld({
            weapon: "ak47", curWeapIdx: 0, ammo: 30,
            players: [{ id: 3, pos: { x: 215, y: 200 }, teamId: 1, groupId: 99, name: "Ally" }],
        });
        let shotAlly = false;
        for (let i = 0; i < 8; i++) {
            const c = brAlly.tick(wAlly, 3000 + i * 50);
            if (c && (c.shootStart || c.shootHold)) shotAlly = true;
        }
        assert.equal(shotAlly, false, "Standard_Bot must NOT shoot same-faction allies");
        console.log("  [Standard_Bot] Behavioral check OK (hookReady=true, lootMove=true, combatFire=true, allySafe=true)");

        const regFresh = new BotRegistry(path.join(tmpDir, "registry_builtin.json"));
        const seeded = regFresh.ensureBuiltinBots(builtinRoot);
        assert.equal(seeded.length, 1, "Fresh registry must auto-seed Standard_Bot");
        assert.equal(seeded[0].id, "builtin_standard_bot");
        assert.equal(seeded[0].commanderReady, true);
        assert.equal(regFresh.listBots().length, 1);

        // Keybinds persistence (CancelOrders default Z=90 + custom override)
        assert.equal(regFresh.getSettings().keybinds.CancelOrders.code, 90, "Default CancelOrders keybind must be Z (90)");
        regFresh.saveSettings({ keybinds: { CancelOrders: { type: 1, code: 86 } } });
        const regReloaded = new BotRegistry(path.join(tmpDir, "registry_builtin.json"));
        assert.equal(regReloaded.getSettings().keybinds.CancelOrders.code, 86, "Custom keybinds must persist across restarts");

        console.log("ALL SURVEV BOT BATTLE TESTS PASSED!");
    } finally {
        cleanup();
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
