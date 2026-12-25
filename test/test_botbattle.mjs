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
        assert.equal(pyRes.language, "python");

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

        console.log("ALL SURVEV BOT BATTLE TESTS PASSED!");
    } finally {
        cleanup();
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
