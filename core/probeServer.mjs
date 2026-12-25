// Zero-dependency standalone RFC 6455 WebSocket + Survev v1029 binary probe server.
// Used strictly to verify bot compatibility (JoinMsg -> JoinedMsg/MapMsg/UpdateMsg -> InputMsg).

import crypto from "node:crypto";
import http from "node:http";

export const PROTOCOL_VERSION = 1029;

export const MsgType = {
    None: 0,
    Join: 1,
    Input: 3,
    Joined: 5,
    Update: 6,
    Map: 10,
};

// Exact wire IDs from botbattle-survev-sourcecode (10-bit writeGameType)
export const GAME_TYPE_IDS = {
    "": 0,
    fists: 442,
    "1xscope": 346,
    outfitBase: 489,
    backpack00: 333,
    heal_basic: 94,
    boost_basic: 101,
};

const BAG_SIZE_KEYS_COUNT = 25;
const ONE_X_SCOPE_BAG_IDX = 20;
const BIT_SIZE_ANIM = 4;
const BIT_SIZE_ACTION = 3;
const MAX_POSITION = 1024;
const MAP_NAME_MAX_LEN = 24;
const PLAYER_NAME_MAX_LEN = 16;

const UpdateExtFlags = {
    FullObjects: 1 << 1,
    ActivePlayerId: 1 << 2,
    Gas: 1 << 3,
    GasCircle: 1 << 4,
    PlayerInfos: 1 << 5,
};

export class BitStream {
    constructor(input, byteLength) {
        if (input instanceof ArrayBuffer) {
            this.bytes = new Uint8Array(input, 0, byteLength ?? input.byteLength);
        } else if (ArrayBuffer.isView(input)) {
            this.bytes = new Uint8Array(input.buffer, input.byteOffset, byteLength ?? input.byteLength);
        } else {
            const buf = new ArrayBuffer(input || 4096);
            this.bytes = new Uint8Array(buf);
        }
        this.index = 0;
        this._dv = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    }

    get byteIndex() {
        return Math.ceil(this.index / 8);
    }

    set byteIndex(v) {
        this.index = v * 8;
    }

    getBuffer() {
        return new Uint8Array(this.bytes.buffer, this.bytes.byteOffset, this.byteIndex);
    }

    writeBits(value, bits) {
        let v = value;
        for (let i = 0; i < bits; ) {
            let wrote;
            if (bits - i >= 8 && (this.index & 7) === 0) {
                this.bytes[this.index >> 3] = v & 0xff;
                wrote = 8;
            } else {
                const remaining = bits - i;
                const bitOffset = this.index & 7;
                const byteOffset = this.index >> 3;
                wrote = Math.min(remaining, 8 - bitOffset);
                const mask = (1 << wrote) - 1;
                const writeBits = v & mask;
                const destMask = ~(mask << bitOffset);
                this.bytes[byteOffset] = (this.bytes[byteOffset] & destMask) | (writeBits << bitOffset);
            }
            v = v >>> wrote;
            this.index += wrote;
            i += wrote;
        }
    }

    readBits(bits) {
        let value = 0;
        let offset = this.index;
        for (let i = 0; i < bits; ) {
            const available = this.bytes.length * 8 - offset;
            if (available <= 0) break;
            const remaining = bits - i;
            const bitOffset = offset & 7;
            const curByte = this.bytes[offset >> 3];
            const read = Math.min(remaining, 8 - bitOffset);
            const mask = (1 << read) - 1;
            value |= ((curByte >> bitOffset) & mask) << i;
            offset += read;
            i += read;
        }
        this.index = offset;
        return value >>> 0;
    }

    writeBoolean(v) {
        this.writeBits(v ? 1 : 0, 1);
    }

    writeUint8(v) {
        this.writeBits(v & 0xff, 8);
    }

    readUint8() {
        return this.readBits(8);
    }

    writeUint16(v) {
        this.writeBits(v & 0xffff, 16);
    }

    writeUint32(v) {
        this.writeBits(v >>> 0, 32);
    }

    readUint32() {
        return this.readBits(32) >>> 0;
    }

    writeFloat32(f) {
        const tmp = new ArrayBuffer(4);
        const dv = new DataView(tmp);
        dv.setFloat32(0, f, true);
        const u = new Uint8Array(tmp);
        for (let i = 0; i < 4; i++) this.writeUint8(u[i]);
    }

    writeFloat(f, min, max, bits) {
        const range = (1 << bits) - 1;
        const clamped = Math.max(min, Math.min(max, f));
        const t = (clamped - min) / (max - min);
        this.writeBits((t * range + 0.5) | 0, bits);
    }

    writeMapPos(vec, bits = 16) {
        this.writeFloat(vec.x, 0, MAX_POSITION, bits);
        this.writeFloat(vec.y, 0, MAX_POSITION, bits);
    }

    writeUnitVec(vec, bits = 8) {
        this.writeFloat(vec.x, -1.0001, 1.0001, bits);
        this.writeFloat(vec.y, -1.0001, 1.0001, bits);
    }

    writeString(str, fixedLen) {
        const s = String(str ?? "");
        const length = fixedLen ?? s.length + 1;
        for (let i = 0; i < length; i++) {
            const code = i < s.length ? s.charCodeAt(i) & 0xff : 0;
            this.writeUint8(code);
        }
    }

    readString(fixedLen) {
        let out = "";
        let i = 0;
        let ended = false;
        while (this.index + 8 <= this.bytes.length * 8) {
            if (fixedLen !== undefined && i >= fixedLen) break;
            const c = this.readUint8();
            i++;
            if (c === 0) {
                if (fixedLen === undefined) break;
                ended = true;
                continue;
            }
            if (!ended) out += String.fromCharCode(c);
        }
        return out;
    }

    writeGameType(idOrKey) {
        const id = typeof idOrKey === "number" ? idOrKey : GAME_TYPE_IDS[idOrKey] ?? 0;
        this.writeBits(id, 10);
    }

    writeAlignToNextByte() {
        const off = 8 - (this.index % 8);
        if (off < 8) this.writeBits(0, off);
    }

    readAlignToNextByte() {
        const off = 8 - (this.index % 8);
        if (off < 8) this.readBits(off);
    }
}

export function encodeJoinMsg({ protocol = PROTOCOL_VERSION, joinToken = "", name = "Bot" }) {
    const s = new BitStream(512);
    s.writeUint8(MsgType.Join);
    s.writeUint32(protocol);
    s.writeString(joinToken);
    s.writeString(name, PLAYER_NAME_MAX_LEN);
    s.writeBoolean(false); // useTouch
    s.writeBoolean(false); // isMobile
    s.writeBoolean(false); // bot
    s.writeGameType(""); // outfit
    s.writeGameType(""); // melee
    s.writeGameType(""); // heal
    s.writeGameType(""); // boost
    s.writeBits(0, 8); // emotes len
    s.writeAlignToNextByte();
    return s.getBuffer();
}

export function encodeInputMsg({ seq = 1, moveRight = true } = {}) {
    const s = new BitStream(128);
    s.writeUint8(MsgType.Input);
    s.writeUint8(seq);
    s.writeBoolean(false); // moveLeft
    s.writeBoolean(moveRight); // moveRight
    s.writeBoolean(false); // moveUp
    s.writeBoolean(false); // moveDown
    s.writeBoolean(false); // shootStart
    s.writeBoolean(false); // shootHold
    s.writeBoolean(false); // portrait
    s.writeBoolean(false); // touchMoveActive
    s.writeUnitVec({ x: 1, y: 0 }, 10);
    s.writeFloat(10, 0, 64, 8);
    s.writeBits(0, 4); // inputs len
    s.writeGameType("");
    s.writeAlignToNextByte();
    return s.getBuffer();
}

function buildJoinedFrame() {
    const s = new BitStream(128);
    s.writeUint8(MsgType.Joined);
    s.writeUint8(4); // teamMode = Squad
    s.writeUint16(1); // playerId = 1
    s.writeBoolean(true); // started
    s.writeBits(0, 8); // emotes len = 0
    s.writeAlignToNextByte();
    return s.getBuffer();
}

function buildMapFrame() {
    const s = new BitStream(256);
    s.writeUint8(MsgType.Map);
    s.writeString("main", MAP_NAME_MAX_LEN);
    s.writeUint32(1234); // seed
    s.writeUint16(256); // width
    s.writeUint16(256); // height
    s.writeUint16(16); // shoreInset
    s.writeUint16(16); // grassInset
    s.writeBits(0, 8); // rivers
    s.writeBits(0, 8); // places
    s.writeBits(0, 16); // objects
    s.writeBits(0, 8); // groundPatches
    s.writeAlignToNextByte();
    return s.getBuffer();
}

function buildInitialUpdateFrame(playerName = "ProbeBot") {
    const s = new BitStream(2048);
    s.writeUint8(MsgType.Update);

    const flags =
        UpdateExtFlags.FullObjects |
        UpdateExtFlags.ActivePlayerId |
        UpdateExtFlags.Gas |
        UpdateExtFlags.GasCircle |
        UpdateExtFlags.PlayerInfos;
    s.writeUint16(flags);

    // fullObjects (1 player)
    s.writeBits(1, 16);
    s.writeUint8(1); // ObjectType.Player
    s.writeUint16(1); // __id = 1
    // partial
    s.writeMapPos({ x: 128, y: 128 }, 16);
    s.writeUnitVec({ x: 1, y: 0 }, 8);
    s.writeAlignToNextByte();
    // full
    s.writeGameType("outfitBase");
    s.writeGameType("backpack00");
    s.writeGameType(""); // helmet
    s.writeGameType(""); // chest
    s.writeGameType("fists"); // activeWeapon
    s.writeBits(0, 2); // layer
    s.writeBoolean(false); // dead
    s.writeBoolean(false); // downed
    s.writeBits(0, BIT_SIZE_ANIM); // animType
    s.writeBits(0, 3); // animSeq
    s.writeBits(0, BIT_SIZE_ACTION); // actionType
    s.writeBits(0, 3); // actionSeq
    s.writeBoolean(false); // wearingPan
    s.writeBoolean(false); // healEffect
    s.writeBoolean(false); // lastStandEffect
    s.writeBoolean(false); // frozen
    s.writeBoolean(false); // hasHaste
    s.writeBoolean(false); // hasActionItem
    s.writeBoolean(false); // hasScale
    s.writeBoolean(false); // hasRole
    s.writeBoolean(false); // hasPerks
    s.writeAlignToNextByte();

    // partObjects = 0
    s.writeBits(0, 16);

    // activePlayerId
    s.writeUint16(1);

    // activePlayerData
    s.writeBoolean(true); // healthDirty
    s.writeFloat(100, 0, 100, 8);
    s.writeBoolean(true); // boostDirty
    s.writeFloat(0, 0, 100, 8);
    s.writeBoolean(true); // zoomDirty
    s.writeUint8(28);
    s.writeBoolean(false); // actionDirty
    s.writeBoolean(true); // inventoryDirty
    s.writeGameType("1xscope");
    for (let i = 0; i < BAG_SIZE_KEYS_COUNT; i++) {
        if (i === ONE_X_SCOPE_BAG_IDX) {
            s.writeBoolean(true);
            s.writeBits(1, 9);
        } else {
            s.writeBoolean(false);
        }
    }
    s.writeBoolean(true); // weapsDirty
    s.writeBits(2, 2); // curWeapIdx = melee (2)
    // 4 weapon slots
    s.writeGameType("");
    s.writeUint8(0);
    s.writeGameType("");
    s.writeUint8(0);
    s.writeGameType("fists");
    s.writeUint8(0);
    s.writeGameType("");
    s.writeUint8(0);
    s.writeBoolean(false); // spectatorCountDirty
    s.writeAlignToNextByte();

    // gasData
    s.writeUint8(1); // mode = Waiting
    s.writeFloat32(60); // duration
    s.writeMapPos({ x: 128, y: 128 }, 16);
    s.writeMapPos({ x: 128, y: 128 }, 16);
    s.writeFloat(180, 0, 2048, 16);
    s.writeFloat(120, 0, 2048, 16);

    // gasT
    s.writeFloat(0, 0, 1, 16);

    // playerInfos (1 player)
    s.writeBits(1, 8);
    s.writeUint16(1); // playerId
    s.writeUint8(1); // teamId
    s.writeUint8(1); // groupId
    s.writeString(playerName);
    s.writeGameType("heal_basic");
    s.writeGameType("boost_basic");
    s.writeAlignToNextByte();

    // ack
    s.writeUint8(0);
    s.writeAlignToNextByte();
    return s.getBuffer();
}

function encodeWsBinaryFrame(payload) {
    const data = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
    const len = data.length;
    let header;
    if (len < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x82; // FIN + binary
        header[1] = len;
    } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x82;
        header[1] = 126;
        header.writeUInt16BE(len, 2);
    } else {
        header = Buffer.alloc(10);
        header[0] = 0x82;
        header[1] = 127;
        header.writeBigUInt64BE(BigInt(len), 2);
    }
    return Buffer.concat([header, Buffer.from(data.buffer, data.byteOffset, data.byteLength)]);
}

function decodeWsFrames(bufferState, onFrame) {
    while (bufferState.buf.length >= 2) {
        const b0 = bufferState.buf[0];
        const b1 = bufferState.buf[1];
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let offset = 2;

        if (len === 126) {
            if (bufferState.buf.length < 4) return;
            len = bufferState.buf.readUInt16BE(2);
            offset = 4;
        } else if (len === 127) {
            if (bufferState.buf.length < 10) return;
            len = Number(bufferState.buf.readBigUInt64BE(2));
            offset = 10;
        }

        const maskLen = masked ? 4 : 0;
        if (bufferState.buf.length < offset + maskLen + len) return;

        const mask = masked ? bufferState.buf.subarray(offset, offset + 4) : null;
        offset += maskLen;
        const payload = Buffer.from(bufferState.buf.subarray(offset, offset + len));
        if (mask) {
            for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        }
        bufferState.buf = bufferState.buf.subarray(offset + len);
        onFrame(opcode, payload);
    }
}

export async function startProbeServer({ expectedToken, timeoutMs = 8000 } = {}) {
    const token = expectedToken || `probe_${crypto.randomBytes(8).toString("hex")}`;
    const result = {
        ok: false,
        wsConnected: false,
        joinReceived: false,
        protocolOk: false,
        protocolReceived: null,
        tokenMatched: false,
        tokenReceived: "",
        nameReceived: "",
        inputCount: 0,
        errorReason: "",
    };

    let resolveResult;
    let settled = false;
    const resultPromise = new Promise((resolve) => {
        resolveResult = resolve;
    });

    function finish(reason = "") {
        if (settled) return;
        settled = true;
        if (reason && !result.errorReason) result.errorReason = reason;
        result.ok =
            result.wsConnected &&
            result.joinReceived &&
            result.protocolOk &&
            result.tokenMatched &&
            result.inputCount >= 1;
        clearTimeout(timer);
        clearInterval(tickTimer);
        resolveResult({ ...result });
    }

    const activeSockets = new Set();

    const server = http.createServer((req, res) => {
        if ((req.url || "").startsWith("/health")) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: true, protocolVersion: PROTOCOL_VERSION }));
            return;
        }
        res.writeHead(404);
        res.end("Not found");
    });

    server.on("upgrade", (req, socket) => {
        const wsKey = req.headers["sec-websocket-key"];
        if (!wsKey) {
            socket.destroy();
            return;
        }
        const accept = crypto
            .createHash("sha1")
            .update(wsKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
            .digest("base64");

        socket.write(
            [
                "HTTP/1.1 101 Switching Protocols",
                "Upgrade: websocket",
                "Connection: Upgrade",
                `Sec-WebSocket-Accept: ${accept}`,
                "\r\n",
            ].join("\r\n"),
        );

        activeSockets.add(socket);
        result.wsConnected = true;

        const state = { buf: Buffer.alloc(0) };

        socket.on("data", (chunk) => {
            state.buf = Buffer.concat([state.buf, chunk]);
            decodeWsFrames(state, (opcode, payload) => {
                if (opcode === 0x08) {
                    socket.end();
                    return;
                }
                if (opcode === 0x09) {
                    // Ping -> Pong
                    const pong = Buffer.concat([Buffer.from([0x8a, payload.length]), payload]);
                    try { socket.write(pong); } catch { /* ignore */ }
                    return;
                }
                if (opcode !== 0x02 || payload.length === 0) return;

                const s = new BitStream(payload);
                const msgType = s.readUint8();

                if (msgType === MsgType.Join && !result.joinReceived) {
                    result.joinReceived = true;
                    result.protocolReceived = s.readUint32();
                    result.tokenReceived = s.readString();
                    result.nameReceived = s.readString(PLAYER_NAME_MAX_LEN);
                    result.protocolOk = result.protocolReceived === PROTOCOL_VERSION;
                    result.tokenMatched = result.tokenReceived === token;

                    if (!result.protocolOk) {
                        finish(`protocol_mismatch:${result.protocolReceived}`);
                        return;
                    }
                    if (!result.tokenMatched) {
                        finish("token_mismatch");
                        return;
                    }

                    // Send valid Survev v1029 handshake frames
                    try {
                        socket.write(encodeWsBinaryFrame(buildJoinedFrame()));
                        socket.write(encodeWsBinaryFrame(buildMapFrame()));
                        socket.write(encodeWsBinaryFrame(buildInitialUpdateFrame(result.nameReceived || "ProbeBot")));
                    } catch (err) {
                        finish(`send_handshake_failed:${err.message}`);
                    }
                } else if (msgType === MsgType.Input && payload.length >= 6) {
                    result.inputCount += 1;
                    if (result.inputCount >= 1) {
                        finish("");
                    }
                }
            });
        });

        socket.on("error", () => {
            activeSockets.delete(socket);
        });
        socket.on("close", () => {
            activeSockets.delete(socket);
        });
    });

    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });

    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const wsUrl = `ws://127.0.0.1:${port}/play`;

    // Keep sending lightweight heartbeat updates if bot joined and is slow to send first InputMsg
    const tickTimer = setInterval(() => {
        if (!result.joinReceived || !result.protocolOk || !result.tokenMatched || settled) return;
        const frame = encodeWsBinaryFrame(buildInitialUpdateFrame(result.nameReceived || "ProbeBot"));
        for (const sock of activeSockets) {
            try { sock.write(frame); } catch { /* ignore */ }
        }
    }, 350);

    const timer = setTimeout(() => {
        finish("timeout");
    }, timeoutMs);

    return {
        port,
        wsUrl,
        expectedToken: token,
        waitForResult: () => resultPromise,
        stop: async () => {
            finish("stopped");
            for (const sock of activeSockets) {
                try { sock.destroy(); } catch { /* ignore */ }
            }
            activeSockets.clear();
            await new Promise((resolve) => server.close(() => resolve()));
        },
    };
}
