// Decoupled Commander Mode Middleware (`survev_bot_core/runtime/commanderOverlay.mjs`).
//
// Zero-invasive steering overlay shared by NORL, RL V3, RL V4, and RL V5.
// - Completely DISABLED unless BOTBATTLE_COMMANDER=1 (or opts.commanderEnabled=true).
// - Preserves 100% of bot combat micro: aimDir, aimDist, shootStart, shootHold,
//   useItem, reload, weapon swaps, revive, and loot pickup.
// - Steers only moveDir/WASD via an independent 2-layer A* navigator with:
//     * deployment freeze
//     * attack_move (yields moveDir in combat <28u, auto-clears on arrival)
//     * force_march (keeps A* moveDir while fighting/healing, auto-clears on arrival)
//     * hold (full native AI inside radius, pulls back outside radius+2.5, auto-releases for gas)
//     * free (clears order immediately)
// - Reads optional NDJSON commands from process.stdin ONLY when attachCommanderStdin() is invoked.

import { GAME_CONFIG } from "./defsData.mjs";
import { collider, math, sameLayer, v2 } from "./geom.mjs";

const GRID_HALF = 48; // 97x97 per floor
const GRID_DIM = GRID_HALF * 2 + 1; // 97
const LAYER_SIZE = GRID_DIM * GRID_DIM; // 9,409
const TOTAL_NODES = LAYER_SIZE * 2; // 18,818

const CELL_FREE = 0;
const CELL_DOOR = 1;
const CELL_BREAKABLE = 2;
const CELL_LETHAL = 255;

const PLAYER_PAD = 0.95;
const REPLAN_MS = 320;
const STUCK_WINDOW_MS = 650;
const STUCK_DIST_EPS = 0.55;
const SLIDE_DURATION_MS = 450;
const CLOSE_COMBAT_RADIUS = 28;
const HOLD_HYSTERESIS = 2.5;
const PORTAL_COST = 3.0;
const DOOR_EXTRA_COST = 3.5;
const BREAKABLE_EXTRA_COST = 14.0;
const SQRT2 = Math.SQRT2;

// 8-connected neighbor offsets
const NB_DX = [-1, 0, 1, -1, 1, -1, 0, 1];
const NB_DY = [-1, -1, -1, 0, 0, 1, 1, 1];
const NB_COST = [SQRT2, 1, SQRT2, 1, 1, SQRT2, 1, SQRT2];

const _stdinHandlers = new Set();
let _stdinAttached = false;
let _stdinBuffer = "";

function _onStdinData(chunk) {
    _stdinBuffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let nlIdx = _stdinBuffer.indexOf("\n");
    while (nlIdx !== -1) {
        const line = _stdinBuffer.slice(0, nlIdx).trim();
        _stdinBuffer = _stdinBuffer.slice(nlIdx + 1);
        nlIdx = _stdinBuffer.indexOf("\n");
        if (!line) continue;
        let msg;
        try {
            msg = JSON.parse(line);
        } catch {
            continue;
        }
        if (!msg || typeof msg !== "object") continue;
        for (const handler of _stdinHandlers) {
            try {
                handler(msg);
            } catch {
                // ignore faulty listener
            }
        }
    }
}

/**
 * Attaches a singleton NDJSON line reader to process.stdin (only called when
 * Commander mode is explicitly enabled). Returns an unsubscribe function.
 * @param {(msg: object) => void} handler
 * @returns {() => void}
 */
export function attachCommanderStdin(handler) {
    if (typeof handler !== "function") return () => {};
    _stdinHandlers.add(handler);
    if (!_stdinAttached && typeof process !== "undefined" && process.stdin) {
        _stdinAttached = true;
        try {
            process.stdin.setEncoding("utf8");
            process.stdin.on("data", _onStdinData);
            process.stdin.on("error", () => {});
            if (typeof process.stdin.resume === "function") process.stdin.resume();
            if (typeof process.stdin.unref === "function") process.stdin.unref();
        } catch {
            // stdin unavailable
        }
    }
    return () => {
        _stdinHandlers.delete(handler);
    };
}

function getLiveGasCircle(world) {
    const gas = world && world.gas;
    if (!gas || !gas.mode || gas.mode === 0) return null;
    const oldC = gas.circleOld;
    const newC = gas.circleNew;
    if (!oldC || !oldC.pos) return null;
    if (gas.mode === 2 && newC && newC.pos) {
        const t = math.clamp(Number(gas.circleT) || 0, 0, 1);
        return {
            pos: {
                x: oldC.pos.x + (newC.pos.x - oldC.pos.x) * t,
                y: oldC.pos.y + (newC.pos.y - oldC.pos.y) * t,
            },
            rad: oldC.rad + (newC.rad - oldC.rad) * t,
        };
    }
    return {
        pos: { x: oldC.pos.x, y: oldC.pos.y },
        rad: Number(oldC.rad) || 0,
    };
}

function clampInsideMapAndGas(world, pos) {
    const map = world && world.map;
    const w = (map && map.width) || 960;
    const h = (map && map.height) || 960;
    const pad = ((map && map.shoreInset) || 16) + 2;
    let x = math.clamp(pos.x, pad, Math.max(pad, w - pad));
    let y = math.clamp(pos.y, pad, Math.max(pad, h - pad));

    const gas = getLiveGasCircle(world);
    if (gas && gas.rad > 12) {
        const safeRad = Math.max(4, gas.rad - 4.5);
        const dx = x - gas.pos.x;
        const dy = y - gas.pos.y;
        const d = Math.hypot(dx, dy);
        if (d > safeRad) {
            const s = safeRad / Math.max(1e-5, d);
            x = gas.pos.x + dx * s;
            y = gas.pos.y + dy * s;
        }
    }
    return { x, y };
}

function getAabbCenter(aabb) {
    return {
        x: (aabb.min.x + aabb.max.x) * 0.5,
        y: (aabb.min.y + aabb.max.y) * 0.5,
    };
}

function normalizeFloor(layer) {
    return layer === 1 ? 1 : 0;
}

export class CommanderOverlay {
    constructor(opts = {}) {
        this.unitId = String(opts.unitId || "");
        this.phase = opts.phase === "deployment" ? "deployment" : "combat";
        this.activeOrder = null;

        // Reusable typed arrays for 2-layer A* (0 per-tick allocations)
        this._cellCost = new Uint8Array(TOTAL_NODES);
        this._closed = new Uint8Array(TOTAL_NODES);
        this._gScore = new Float32Array(TOTAL_NODES);
        this._fScore = new Float32Array(TOTAL_NODES);
        this._cameFrom = new Int32Array(TOTAL_NODES);
        this._stamp = new Int32Array(TOTAL_NODES);
        this._curStamp = 1;
        this._heapIdx = new Int32Array(TOTAL_NODES);
        this._heapF = new Float32Array(TOTAL_NODES);

        // Cached plan state
        this._waypoints = [];
        this._wpIdx = 0;
        this._goalKey = "";
        this._replanAt = 0;
        this._portals = []; // [{ a, b }] in world coords

        // Stuck detection state
        this._lastProgressPos = null;
        this._lastProgressAt = 0;
        this._stuckCount = 0;
        this._slideUntil = 0;
        this._slideSign = 1;
        this._slideAngle = 0;
        this._orderBestDist = Infinity;
        this._orderLastProgressAt = 0;
    }

    handleMessage(msg, now = Date.now()) {
        if (!msg || typeof msg !== "object") return;
        if (msg.unitId && this.unitId && String(msg.unitId) !== this.unitId) return;
        this.setOrder(msg, now);
    }

    setOrder(msg, now = Date.now()) {
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "commander_phase") {
            this.phase = msg.phase === "deployment" ? "deployment" : "combat";
            if (this.phase === "deployment") {
                this._invalidatePath();
            }
            return;
        }
        if (msg.type !== "commander_order") return;
        const stance = msg.stance ? String(msg.stance) : "free";
        if (stance === "free" || !stance) {
            this.activeOrder = null;
            this._invalidatePath();
            return;
        }
        const x = Number(msg.x);
        const y = Number(msg.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        const validStance = stance === "force_march" || stance === "hold" ? stance : "attack_move";
        const defaultRad = validStance === "hold" ? 14 : 10;
        const radius = Math.max(4, Number(msg.radius) || defaultRad);
        this.activeOrder = {
            orderId: Number(msg.orderId) || now,
            stance: validStance,
            x,
            y,
            radius,
            issuedAt: now,
        };
        this._invalidatePath();
    }

    _invalidatePath() {
        this._waypoints = [];
        this._wpIdx = 0;
        this._goalKey = "";
        this._replanAt = 0;
        this._slideUntil = 0;
        this._lastProgressPos = null;
        this._lastProgressAt = 0;
        this._stuckCount = 0;
        this._orderBestDist = Infinity;
        this._orderLastProgressAt = 0;
    }

    _nextStamp() {
        this._curStamp += 1;
        if (this._curStamp >= 0x70000000) {
            this._stamp.fill(0);
            this._curStamp = 1;
        }
        return this._curStamp;
    }

    _heapPush(size, idx, f) {
        let i = size;
        this._heapIdx[i] = idx;
        this._heapF[i] = f;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (this._heapF[p] <= this._heapF[i]) break;
            const ti = this._heapIdx[p];
            const tf = this._heapF[p];
            this._heapIdx[p] = this._heapIdx[i];
            this._heapF[p] = this._heapF[i];
            this._heapIdx[i] = ti;
            this._heapF[i] = tf;
            i = p;
        }
        return size + 1;
    }

    _heapPop(size) {
        const out = this._heapIdx[0];
        const last = size - 1;
        if (last > 0) {
            this._heapIdx[0] = this._heapIdx[last];
            this._heapF[0] = this._heapF[last];
            let i = 0;
            while (true) {
                const l = (i << 1) + 1;
                const r = l + 1;
                let s = i;
                if (l < last && this._heapF[l] < this._heapF[s]) s = l;
                if (r < last && this._heapF[r] < this._heapF[s]) s = r;
                if (s === i) break;
                const ti = this._heapIdx[i];
                const tf = this._heapF[i];
                this._heapIdx[i] = this._heapIdx[s];
                this._heapF[i] = this._heapF[s];
                this._heapIdx[s] = ti;
                this._heapF[s] = tf;
                i = s;
            }
        }
        return out;
    }

    _rasterizeGrid(world, originX, originY) {
        this._cellCost.fill(CELL_FREE);
        const minWx = originX - GRID_HALF;
        const maxWx = originX + GRID_HALF;
        const minWy = originY - GRID_HALF;
        const maxWy = originY + GRID_HALF;

        const obstacles = (world && world.obstacles) || [];
        for (let i = 0; i < obstacles.length; i++) {
            const obs = obstacles[i];
            if (!obs || obs.dead || !obs.collidable || obs.isBush || obs.isSkin) continue;
            const col = obs.collider;
            if (!col) continue;

            // Classify cell cost
            let code = CELL_LETHAL;
            const isClosedUnlockedDoor =
                obs.isDoor && obs.door && !obs.door.open && !obs.door.locked;
            if (obs.isDoor && obs.door && obs.door.open) {
                continue;
            } else if (isClosedUnlockedDoor) {
                code = CELL_DOOR;
            } else if (
                obs.destructible &&
                !obs.isWall &&
                !obs.armorPlated &&
                !obs.stonePlated
            ) {
                code = CELL_BREAKABLE;
            }

            const aabb = collider.toAabb(col);
            if (!aabb || !aabb.min || !aabb.max) continue;
            const pad = code === CELL_DOOR ? 0.55 : PLAYER_PAD;
            const x0 = aabb.min.x - pad;
            const x1 = aabb.max.x + pad;
            const y0 = aabb.min.y - pad;
            const y1 = aabb.max.y + pad;
            if (x1 < minWx || x0 > maxWx || y1 < minWy || y0 > maxWy) continue;

            const gx0 = math.clamp(Math.floor(x0 - minWx), 0, GRID_DIM - 1);
            const gx1 = math.clamp(Math.ceil(x1 - minWx), 0, GRID_DIM - 1);
            const gy0 = math.clamp(Math.floor(y0 - minWy), 0, GRID_DIM - 1);
            const gy1 = math.clamp(Math.ceil(y1 - minWy), 0, GRID_DIM - 1);

            const floorLayer = normalizeFloor(obs.layer);
            const baseOffset = floorLayer * LAYER_SIZE;

            for (let gy = gy0; gy <= gy1; gy++) {
                const wy = minWy + gy;
                const rowOff = baseOffset + gy * GRID_DIM;
                for (let gx = gx0; gx <= gx1; gx++) {
                    const wx = minWx + gx;
                    if (wx < x0 || wx > x1 || wy < y0 || wy > y1) continue;
                    if (col.type === collider.Type.Circle && col.pos) {
                        const r = (col.rad || 1) + pad;
                        const dx = wx - col.pos.x;
                        const dy = wy - col.pos.y;
                        if (dx * dx + dy * dy > r * r) continue;
                    }
                    const nIdx = rowOff + gx;
                    if (code > this._cellCost[nIdx]) {
                        this._cellCost[nIdx] = code;
                    }
                }
            }
        }

        // Collect stair portals (floor 0 <-> floor 1) inside local window
        this._portals.length = 0;
        const structures = (world && world.structures) || [];
        for (let i = 0; i < structures.length; i++) {
            const st = structures[i];
            if (!st || !Array.isArray(st.stairs)) continue;
            for (let j = 0; j < st.stairs.length; j++) {
                const sd = st.stairs[j];
                if (!sd || sd.lootOnly || !sd.upAabb || !sd.downAabb) continue;
                const upC = getAabbCenter(sd.upAabb);
                const downC = getAabbCenter(sd.downAabb);
                const ugx = Math.round(upC.x - minWx);
                const ugy = Math.round(upC.y - minWy);
                const dgx = Math.round(downC.x - minWx);
                const dgy = Math.round(downC.y - minWy);
                if (
                    ugx < 0 || ugx >= GRID_DIM || ugy < 0 || ugy >= GRID_DIM ||
                    dgx < 0 || dgx >= GRID_DIM || dgy < 0 || dgy >= GRID_DIM
                ) {
                    continue;
                }
                const upNode = ugy * GRID_DIM + ugx;
                const downNode = LAYER_SIZE + dgy * GRID_DIM + dgx;
                // Carve stair portal endpoints traversable
                this._cellCost[upNode] = CELL_FREE;
                this._cellCost[downNode] = CELL_FREE;
                this._portals.push({ upNode, downNode });
            }
        }
    }

    _findNearestWalkable(gx, gy, floor) {
        const base = floor * LAYER_SIZE;
        if (this._cellCost[base + gy * GRID_DIM + gx] !== CELL_LETHAL) {
            return base + gy * GRID_DIM + gx;
        }
        for (let r = 1; r <= 6; r++) {
            for (let dy = -r; dy <= r; dy++) {
                for (let dx = -r; dx <= r; dx++) {
                    if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
                    const nx = gx + dx;
                    const ny = gy + dy;
                    if (nx < 0 || nx >= GRID_DIM || ny < 0 || ny >= GRID_DIM) continue;
                    const idx = base + ny * GRID_DIM + nx;
                    if (this._cellCost[idx] !== CELL_LETHAL) return idx;
                }
            }
        }
        return base + gy * GRID_DIM + gx;
    }

    _planPath(world, self, targetPos) {
        const originX = Math.round(self.pos.x);
        const originY = Math.round(self.pos.y);
        const minWx = originX - GRID_HALF;
        const minWy = originY - GRID_HALF;

        this._rasterizeGrid(world, originX, originY);

        const startFloor = normalizeFloor(self.layer);
        const startGx = GRID_HALF;
        const startGy = GRID_HALF;
        const startNode = startFloor * LAYER_SIZE + startGy * GRID_DIM + startGx;
        // Ensure start cell is never sealed
        this._cellCost[startNode] = CELL_FREE;

        // Project far target onto the 44u local window boundary
        const dxW = targetPos.x - self.pos.x;
        const dyW = targetPos.y - self.pos.y;
        const dW = Math.hypot(dxW, dyW);
        let subX = targetPos.x;
        let subY = targetPos.y;
        const maxLocal = GRID_HALF - 4;
        if (dW > maxLocal) {
            const s = maxLocal / dW;
            subX = self.pos.x + dxW * s;
            subY = self.pos.y + dyW * s;
        }

        const rawGoalGx = math.clamp(Math.round(subX - minWx), 0, GRID_DIM - 1);
        const rawGoalGy = math.clamp(Math.round(subY - minWy), 0, GRID_DIM - 1);
        const goalFloor = startFloor;
        const goalNode = this._findNearestWalkable(rawGoalGx, rawGoalGy, goalFloor);
        const goalGx = goalNode % GRID_DIM;
        const goalGy = ((goalNode % LAYER_SIZE) - goalGx) / GRID_DIM;

        // Quick lookup map for stair portals
        const portalAdj = new Map();
        for (let i = 0; i < this._portals.length; i++) {
            const p = this._portals[i];
            if (!portalAdj.has(p.upNode)) portalAdj.set(p.upNode, []);
            if (!portalAdj.has(p.downNode)) portalAdj.set(p.downNode, []);
            portalAdj.get(p.upNode).push(p.downNode);
            portalAdj.get(p.downNode).push(p.upNode);
        }

        const stamp = this._nextStamp();
        this._stamp[startNode] = stamp;
        this._closed[startNode] = 0;
        this._gScore[startNode] = 0;
        this._cameFrom[startNode] = -1;
        const startH = Math.hypot(goalGx - startGx, goalGy - startGy);
        this._fScore[startNode] = startH;

        let heapSize = this._heapPush(0, startNode, startH);
        let bestNode = startNode;
        let bestH = startH;
        let iterations = 0;
        const maxIterations = 3500;

        while (heapSize > 0 && iterations++ < maxIterations) {
            const cur = this._heapPop(heapSize);
            heapSize -= 1;
            if (this._closed[cur]) continue;
            this._closed[cur] = 1;

            if (cur === goalNode) {
                bestNode = cur;
                break;
            }

            const curFloor = cur >= LAYER_SIZE ? 1 : 0;
            const rem = cur - curFloor * LAYER_SIZE;
            const cx = rem % GRID_DIM;
            const cy = (rem - cx) / GRID_DIM;
            const curG = this._gScore[cur];

            const ch = Math.hypot(goalGx - cx, goalGy - cy) + (curFloor !== goalFloor ? 4 : 0);
            if (ch < bestH) {
                bestH = ch;
                bestNode = cur;
            }

            for (let k = 0; k < 8; k++) {
                const nx = cx + NB_DX[k];
                const ny = cy + NB_DY[k];
                if (nx < 0 || nx >= GRID_DIM || ny < 0 || ny >= GRID_DIM) continue;
                const nIdx = curFloor * LAYER_SIZE + ny * GRID_DIM + nx;
                const cCode = this._cellCost[nIdx];
                if (cCode === CELL_LETHAL) continue;

                // Prevent diagonal corner clipping through lethal walls
                if (NB_DX[k] !== 0 && NB_DY[k] !== 0) {
                    const adj1 = this._cellCost[curFloor * LAYER_SIZE + cy * GRID_DIM + nx];
                    const adj2 = this._cellCost[curFloor * LAYER_SIZE + ny * GRID_DIM + cx];
                    if (adj1 === CELL_LETHAL || adj2 === CELL_LETHAL) continue;
                }

                let stepCost = NB_COST[k];
                if (cCode === CELL_DOOR) stepCost += DOOR_EXTRA_COST;
                else if (cCode === CELL_BREAKABLE) stepCost += BREAKABLE_EXTRA_COST;

                const tentG = curG + stepCost;
                if (this._stamp[nIdx] !== stamp) {
                    this._stamp[nIdx] = stamp;
                    this._closed[nIdx] = 0;
                    this._gScore[nIdx] = Infinity;
                } else if (this._closed[nIdx]) {
                    continue;
                }

                if (tentG < this._gScore[nIdx]) {
                    this._cameFrom[nIdx] = cur;
                    this._gScore[nIdx] = tentG;
                    const f = tentG + Math.hypot(goalGx - nx, goalGy - ny);
                    this._fScore[nIdx] = f;
                    heapSize = this._heapPush(heapSize, nIdx, f);
                }
            }

            // Expand bidirectional stair off-mesh portals
            const links = portalAdj.get(cur);
            if (links) {
                for (let j = 0; j < links.length; j++) {
                    const nIdx = links[j];
                    const tentG = curG + PORTAL_COST;
                    if (this._stamp[nIdx] !== stamp) {
                        this._stamp[nIdx] = stamp;
                        this._closed[nIdx] = 0;
                        this._gScore[nIdx] = Infinity;
                    } else if (this._closed[nIdx]) {
                        continue;
                    }
                    if (tentG < this._gScore[nIdx]) {
                        this._cameFrom[nIdx] = cur;
                        this._gScore[nIdx] = tentG;
                        const nf = nIdx >= LAYER_SIZE ? 1 : 0;
                        const nRem = nIdx - nf * LAYER_SIZE;
                        const ngx = nRem % GRID_DIM;
                        const ngy = (nRem - ngx) / GRID_DIM;
                        const f = tentG + Math.hypot(goalGx - ngx, goalGy - ngy);
                        this._fScore[nIdx] = f;
                        heapSize = this._heapPush(heapSize, nIdx, f);
                    }
                }
            }
        }

        const out = [];
        let trace = bestNode;
        let guard = 0;
        while (trace !== -1 && trace !== startNode && guard++ < 512) {
            const tf = trace >= LAYER_SIZE ? 1 : 0;
            const tRem = trace - tf * LAYER_SIZE;
            const tx = tRem % GRID_DIM;
            const ty = (tRem - tx) / GRID_DIM;
            out.push({ x: minWx + tx, y: minWy + ty, layer: tf });
            trace = this._cameFrom[trace];
        }
        out.reverse();
        if (out.length === 0) {
            out.push({ x: subX, y: subY, layer: startFloor });
        }
        this._waypoints = out;
        this._wpIdx = 0;
    }

    _findNearbyClosedDoor(world, self, dir) {
        const obstacles = (world && world.obstacles) || [];
        for (let i = 0; i < obstacles.length; i++) {
            const obs = obstacles[i];
            if (!obs || obs.dead || !obs.isDoor || !obs.door || obs.door.open || obs.door.locked) {
                continue;
            }
            if (!sameLayer(obs.layer || 0, self.layer || 0)) continue;
            const dx = obs.pos.x - self.pos.x;
            const dy = obs.pos.y - self.pos.y;
            const d = Math.hypot(dx, dy);
            const iRad = (obs.door.interactionRad || 2.5) + 1.2;
            if (d <= iRad && d > 0.01) {
                const dot = (dx * dir.x + dy * dir.y) / d;
                if (dot > 0.25) return obs;
            }
        }
        return null;
    }

    _findBlockingBreakableObstacle(world, self, dir) {
        const obstacles = (world && world.obstacles) || [];
        let best = null;
        let bestD = 3.9;
        for (let i = 0; i < obstacles.length; i++) {
            const obs = obstacles[i];
            if (!obs || obs.dead || !obs.collidable || obs.isBush || obs.isSkin || obs.isDoor) continue;
            if (obs.destructible === false || obs.indestructible) continue;
            if (!sameLayer(obs.layer || 0, self.layer || 0)) continue;
            const dx = obs.pos.x - self.pos.x;
            const dy = obs.pos.y - self.pos.y;
            const d = Math.hypot(dx, dy);
            if (d <= 0.01 || d > bestD) continue;
            const dot = (dx * dir.x + dy * dir.y) / d;
            if (dot > 0.35) {
                bestD = d;
                best = obs;
            }
        }
        return best;
    }

    _computeAllySeparation(world, self) {
        const players = (world && world.players) || [];
        let sx = 0;
        let sy = 0;
        const sepRad = 2.35;
        for (let i = 0; i < players.length; i++) {
            const p = players[i];
            if (!p || p.dead || p.__id === self.__id || !p.pos) continue;
            if (world.isTeammate && !world.isTeammate(p.__id)) continue;
            if (!sameLayer(p.layer || 0, self.layer || 0)) continue;
            const dx = self.pos.x - p.pos.x;
            const dy = self.pos.y - p.pos.y;
            const d = Math.hypot(dx, dy);
            if (d > 0.01 && d < sepRad) {
                const w = (sepRad - d) / sepRad;
                sx += (dx / d) * w;
                sy += (dy / d) * w;
            }
        }
        const len = Math.hypot(sx, sy);
        if (len <= 0.05) return null;
        const scale = Math.min(0.38, len * 0.32);
        return { x: (sx / len) * scale, y: (sy / len) * scale };
    }

    _hasNearbyWeaponWhileUnarmed(world, self) {
        const slots = self.weapons || [];
        const active = slots[self.curWeapIdx];
        const wType = String((active && active.type) || self.activeWeapon || "").toLowerCase();
        const isUnarmed = !wType || wType === "fists" || wType === "none" || self.curWeapIdx >= 2;
        if (!isUnarmed) return false;
        const loot = (world && world.loot) || [];
        const nonGunRe = /^(ammo|bandage|soda|painkiller|medkit|scope|helmet|chest|backpack|outfit|frag|smoke|mirv|strobe|snowball|potato|mine)/i;
        for (let i = 0; i < loot.length; i++) {
            const it = loot[i];
            if (!it || it.dead || !it.pos || !it.type) continue;
            if (nonGunRe.test(String(it.type))) continue;
            if (!sameLayer(it.layer || 0, self.layer || 0)) continue;
            if (Math.hypot(it.pos.x - self.pos.x, it.pos.y - self.pos.y) <= 10) {
                return true;
            }
        }
        return false;
    }

    _hasCloseCombatThreat(world, self, cmd) {
        if (self.health < 45 && self.action && self.action.type === GAME_CONFIG.Action.UseItem) {
            return true;
        }
        const isFiring = Boolean(cmd.shootStart || cmd.shootHold);
        const players = (world && world.players) || [];
        for (let i = 0; i < players.length; i++) {
            const p = players[i];
            if (!p || p.dead || p.__id === self.__id) continue;
            if (world.isTeammate && world.isTeammate(p.__id)) continue;
            if (!sameLayer(p.layer || 0, self.layer || 0)) continue;
            const d = Math.hypot(p.pos.x - self.pos.x, p.pos.y - self.pos.y);
            if (d <= CLOSE_COMBAT_RADIUS || (isFiring && d <= 65)) {
                return true;
            }
        }
        if (world && typeof world.getEnemies === "function") {
            const enemies = world.getEnemies();
            if (enemies && enemies.length > 0) {
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (!e || !e.pos) continue;
                    if (!sameLayer(e.layer || 0, self.layer || 0)) continue;
                    const d = Math.hypot(e.pos.x - self.pos.x, e.pos.y - self.pos.y);
                    if (d <= CLOSE_COMBAT_RADIUS || (isFiring && d <= 65)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    _computeMoveDir(world, self, rawTarget, now) {
        const target = clampInsideMapAndGas(world, rawTarget);
        const goalKey = `${Math.round(target.x)}_${Math.round(target.y)}`;

        // Stuck detection -> tangential wall slide
        if (!this._lastProgressPos) {
            this._lastProgressPos = { x: self.pos.x, y: self.pos.y };
            this._lastProgressAt = now;
        } else if (now - this._lastProgressAt >= STUCK_WINDOW_MS) {
            const moved = Math.hypot(
                self.pos.x - this._lastProgressPos.x,
                self.pos.y - this._lastProgressPos.y,
            );
            this._lastProgressPos = { x: self.pos.x, y: self.pos.y };
            this._lastProgressAt = now;
            if (moved < STUCK_DIST_EPS) {
                this._stuckCount += 1;
                this._slideSign = -this._slideSign;
                const baseAngle = Math.atan2(target.y - self.pos.y, target.x - self.pos.x);
                this._slideAngle = baseAngle + this._slideSign * (Math.PI * 0.48);
                this._slideUntil = now + SLIDE_DURATION_MS;
                this._replanAt = 0;
            } else {
                this._stuckCount = 0;
            }
        }

        const goalDir = v2.normalizeSafe(
            { x: target.x - self.pos.x, y: target.y - self.pos.y },
            { x: 1, y: 0 },
        );

        if (now < this._slideUntil) {
            const dir = { x: Math.cos(this._slideAngle), y: Math.sin(this._slideAngle) };
            const breakTarget = this._stuckCount >= 2 ? this._findBlockingBreakableObstacle(world, self, goalDir) : null;
            return { dir, needInteractDoor: Boolean(this._findNearbyClosedDoor(world, self, dir)), breakTarget };
        }

        if (
            this._goalKey !== goalKey ||
            this._waypoints.length === 0 ||
            this._wpIdx >= this._waypoints.length ||
            now >= this._replanAt
        ) {
            this._planPath(world, self, target);
            this._goalKey = goalKey;
            this._replanAt = now + REPLAN_MS;
        }

        while (this._wpIdx < this._waypoints.length - 1) {
            const wp = this._waypoints[this._wpIdx];
            const d = Math.hypot(wp.x - self.pos.x, wp.y - self.pos.y);
            if (d <= 1.8) {
                this._wpIdx += 1;
            } else {
                break;
            }
        }

        const nextWp = this._waypoints[this._wpIdx] || target;
        let dir = v2.normalizeSafe(
            { x: nextWp.x - self.pos.x, y: nextWp.y - self.pos.y },
            goalDir,
        );
        const sep = this._computeAllySeparation(world, self);
        if (sep) {
            dir = v2.normalizeSafe({ x: dir.x + sep.x, y: dir.y + sep.y }, dir);
        }
        const needInteractDoor = Boolean(this._findNearbyClosedDoor(world, self, dir));
        const breakTarget = this._stuckCount >= 2 ? this._findBlockingBreakableObstacle(world, self, dir) : null;
        return { dir, needInteractDoor, breakTarget };
    }

    /**
     * Applies commander steering overlay on top of the native bot command.
     * Never modifies aimDir, aimDist, shootStart, shootHold, or useItem outside deployment.
     */
    apply(world, cmd, now = Date.now()) {
        if (!cmd || !world) return cmd;
        const self = typeof world.getSelf === "function" ? world.getSelf() : null;
        if (!self || self.dead || !self.pos) return cmd;

        // 1. Deployment Phase: do not apply commander steering locally.
        // Server (player.ts handleInput) is the Single Source of Truth for deployment freeze,
        // preventing any bot from getting permanently stuck unable to shoot if a phase packet races.
        if (this.phase === "deployment") {
            return cmd;
        }

        // 2. No active order -> 100% untouched native AI
        const order = this.activeOrder;
        if (!order) return cmd;

        const dist = Math.hypot(order.x - self.pos.x, order.y - self.pos.y);

        // 3. Auto-release rules (arrival, TTL expiry, and stall detection)
        if (order.stance === "attack_move" || order.stance === "force_march") {
            const arriveRad = Math.max(order.radius, 11.5);
            if (dist <= arriveRad || (order.issuedAt && now - order.issuedAt > 35000)) {
                this.activeOrder = null;
                this._invalidatePath();
                return cmd;
            }
        } else if (order.stance === "hold") {
            const gas = getLiveGasCircle(world);
            if (gas && gas.rad > 0) {
                const holdGasDist = Math.hypot(order.x - gas.pos.x, order.y - gas.pos.y);
                if (holdGasDist > gas.rad - 3) {
                    this.activeOrder = null;
                    this._invalidatePath();
                    return cmd;
                }
            }
        }

        // 4. Preserve downed/revive behavior completely
        if (self.downed || (self.action && self.action.type === GAME_CONFIG.Action.Revive)) {
            return cmd;
        }

        // 5. Stance arbitration
        if (order.stance === "attack_move") {
            if (this._hasCloseCombatThreat(world, self, cmd) || this._hasNearbyWeaponWhileUnarmed(world, self)) {
                // Yield moveDir to RL4/RL5 for trained strafing/cover/healing or grabbing a nearby gun
                return cmd;
            }
        } else if (order.stance === "hold") {
            if (dist <= order.radius) {
                // Full native AI inside hold ring
                return cmd;
            }
            if (dist <= order.radius + HOLD_HYSTERESIS) {
                // Hysteresis band: don't yank back and forth
                return cmd;
            }
        }

        // 5b. Order-level stall auto-release (e.g. blocked by riverbank/wall/crowd > 7s)
        if (order.stance === "attack_move" || order.stance === "force_march") {
            if (!this._orderLastProgressAt) {
                this._orderBestDist = dist;
                this._orderLastProgressAt = now;
            } else if (dist < this._orderBestDist - 2.5) {
                this._orderBestDist = dist;
                this._orderLastProgressAt = now;
            } else if (now - this._orderLastProgressAt > 7000) {
                this.activeOrder = null;
                this._invalidatePath();
                return cmd;
            }
        }

        // 6. Compute A* moveDir and apply ONLY to movement channel (+ door open / stuck obstacle break)
        const { dir, needInteractDoor, breakTarget } = this._computeMoveDir(
            world,
            self,
            { x: order.x, y: order.y },
            now,
        );

        let inputs = cmd.inputs;
        if (needInteractDoor) {
            const interactCode = GAME_CONFIG.Input.Interact;
            if (!Array.isArray(inputs) || !inputs.includes(interactCode)) {
                inputs = Array.isArray(inputs) ? [...inputs, interactCode] : [interactCode];
            }
        }

        const out = {
            ...cmd,
            moveDir: dir,
            moveRight: dir.x > 0.38,
            moveLeft: dir.x < -0.38,
            moveUp: dir.y > 0.38,
            moveDown: dir.y < -0.38,
            inputs,
        };

        // Permitted single Action exception: break blocking destructible obstacle ONLY when stuck
        // AND no combat threat AND not using item/reviving
        const isBusy = Boolean(self.action && self.action.type && self.action.type !== GAME_CONFIG.Action.None);
        if (breakTarget && !isBusy && !this._hasCloseCombatThreat(world, self, cmd)) {
            const toObs = v2.normalizeSafe(
                { x: breakTarget.pos.x - self.pos.x, y: breakTarget.pos.y - self.pos.y },
                dir,
            );
            out.aimDir = toObs;
            out.aimDist = Math.max(2, Math.hypot(breakTarget.pos.x - self.pos.x, breakTarget.pos.y - self.pos.y));
            out.shootStart = true;
        }
        return out;
    }
}
