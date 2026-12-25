// Full-Screen 60fps RTS Tactical Battlefield (`renderer/commanderMap.js`)
// Powers Survev Bot Battle Commander Mode:
//  - Static terrain cache from server LiveMapLayout
//  - 3-Layer Fog of War (Unexplored -> Explored Memory -> Active Scope Vision Union)
//  - 2-min Deployment Zone + 4 Formation Presets + Ready-Early countdown
//  - Left-drag box select, left-click move (attack_move / deploy), double-click same botLabel
//  - Right-click 4-Way Radial Command Wheel (Attack-Move / Force March / Hold / Auto AI) & Team Pings
//  - Wheel zoom, Middle-drag / Space+drag / WASD pan, clickable Minimap, Control Groups 1..5

(function () {
  const FOG_GRID = 120; // 120x120 cells over 960x960 = 8u per cell
  const FACTION_COLORS = ["#ef4444", "#3b82f6", "#f59e0b", "#a855f7", "#10b981"];
  const PING_META = {
    attack: { label: "TẤN CÔNG", color: "#ef4444" },
    danger: { label: "NGUY HIỂM", color: "#f59e0b" },
    rally: { label: "TẬP KẾT", color: "#4ef2e4" },
    scout: { label: "SOI TẦM NHÌN", color: "#fae39c" },
  };
  const STANCE_COLORS = {
    attack_move: "#fae39c",
    force_march: "#4ef2e4",
    hold: "#a855f7",
  };
  const STANCE_LABELS = {
    attack_move: "TẤN CÔNG - DI CHUYỂN",
    force_march: "HÀNH QUÂN GẤP",
    hold: "CỐ THỦ CHỐT",
    free: "TỰ DO",
  };

  function colorIntToHex(n, fallback = "#4c6b2f") {
    if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
    return `#${(n & 0xffffff).toString(16).padStart(6, "0")}`;
  }

  function fmtClock(sec) {
    const s = Math.max(0, Math.ceil(Number(sec) || 0));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }

  function scopeShortLabel(scope) {
    if (!scope || scope === "1xscope") return "";
    return scope.replace("scope", "");
  }

  function scopeIsOp(scope) {
    return scope === "4xscope" || scope === "8xscope" || scope === "15xscope";
  }

  class CommanderMapController {
    constructor() {
      this.active = false;
      this.canvas = null;
      this.ctx = null;
      this.minimap = null;
      this.mctx = null;
      this.terrainCanvas = null;
      this.fogCanvas = null;
      this.fogCtx = null;

      this.view = null;
      this.room = null;
      this.myId = "";
      this.callbacks = {};
      this.lastGameId = "";
      this.lastPhase = "";
      this.orderSeq = 1;

      this.mapW = 960;
      this.mapH = 960;
      this.explored = new Uint8Array(FOG_GRID * FOG_GRID);

      // Camera (center world coords + px per world unit)
      this.cam = { x: 480, y: 480, zoom: 0.9, minZoom: 0.45, maxZoom: 4.8 };
      this.keysDown = new Set();
      this.spaceHeld = false;

      // Selection & Control Groups
      this.selectedUnitIds = new Set();
      this.controlGroups = { 1: [], 2: [], 3: [], 4: [], 5: [] };
      this.lastGroupTap = { num: 0, ts: 0 };
      this.lastClickUnit = { id: "", ts: 0 };

      // Pointer state
      this.dragMode = null; // null | "box" | "pan" | "minimap"
      this.dragStart = { x: 0, y: 0 };
      this.dragCur = { x: 0, y: 0 };
      this.panCamStart = { x: 0, y: 0 };

      // Radial Wheel
      this.radial = { open: false, mode: "order", screenX: 0, screenY: 0, worldX: 0, worldY: 0, hoverDir: null };

      // FX Ripples & Pings
      this.ripples = [];
      this.pings = [];

      this._rafId = 0;
      this._lastFrameTs = 0;
      this._bound = false;
      this._myReady = false;
    }

    init(callbacks = {}) {
      this.callbacks = callbacks;
      this.canvas = document.getElementById("cmd-canvas");
      this.ctx = this.canvas ? this.canvas.getContext("2d") : null;
      this.minimap = document.getElementById("cmd-minimap");
      this.mctx = this.minimap ? this.minimap.getContext("2d") : null;

      if (!this.terrainCanvas) {
        this.terrainCanvas = document.createElement("canvas");
        this.terrainCanvas.width = 960;
        this.terrainCanvas.height = 960;
      }
      if (!this.fogCanvas) {
        this.fogCanvas = document.createElement("canvas");
        this.fogCanvas.width = 480;
        this.fogCanvas.height = 480;
        this.fogCtx = this.fogCanvas.getContext("2d");
      }

      if (!this._bound) {
        this._bound = true;
        this._bindEvents();
      }
    }

    openMatch({ room, myId, gameId }) {
      this.room = room;
      this.myId = myId;
      this.active = true;
      this._myReady = false;
      this.selectedUnitIds.clear();
      this.controlGroups = { 1: [], 2: [], 3: [], 4: [], 5: [] };
      this.ripples = [];
      this.pings = [];
      this.closeRadial();
      document.getElementById("cmd-victory-modal")?.classList.add("hidden");

      if (gameId && gameId !== this.lastGameId) {
        this.lastGameId = gameId;
        this.lastPhase = "deployment";
        this.explored.fill(0);
        this.view = null;
        this.cam.x = 480;
        this.cam.y = 480;
        this.cam.zoom = 0.85;
        this._paintPlaceholderTerrain();
      }

      this._resize();
      this._updateControlGroupButtons();
      this._startLoop();
    }

    close() {
      this.active = false;
      this.closeRadial();
      if (this._rafId) {
        cancelAnimationFrame(this._rafId);
        this._rafId = 0;
      }
    }

    onCommanderView(view) {
      if (!view) return;
      const isNewGame = view.gameId && view.gameId !== this.lastGameId;
      if (isNewGame) {
        this.lastGameId = view.gameId;
        this.explored.fill(0);
        this.lastPhase = view.phase || "deployment";
      }

      this.view = view;
      this.mapW = view.mapWidth || 960;
      this.mapH = view.mapHeight || 960;

      if (view.mapLayout) {
        this._renderTerrainCache(view.mapLayout);
      }

      // Sync phase transitions to local bot stdin pipes
      if (view.phase && view.phase !== this.lastPhase) {
        const prev = this.lastPhase;
        this.lastPhase = view.phase;
        if (this.callbacks.onPhaseChange) this.callbacks.onPhaseChange(view.phase, prev);
      }

      // Stamp explored Fog-of-War memory cells from ALL living allies
      const allies = view.allies || [];
      const cellW = this.mapW / FOG_GRID;
      const cellH = this.mapH / FOG_GRID;
      for (let i = 0; i < allies.length; i++) {
        const a = allies[i];
        if (!a || (a.health <= 0 && !a.downed)) continue;
        const rad = a.visionRad || 38;
        const minGx = Math.max(0, Math.floor((a.pos.x - rad) / cellW));
        const maxGx = Math.min(FOG_GRID - 1, Math.ceil((a.pos.x + rad) / cellW));
        const minGy = Math.max(0, Math.floor((a.pos.y - rad) / cellH));
        const maxGy = Math.min(FOG_GRID - 1, Math.ceil((a.pos.y + rad) / cellH));
        const rSq = rad * rad;
        for (let gy = minGy; gy <= maxGy; gy++) {
          const wy = (gy + 0.5) * cellH;
          const dy = wy - a.pos.y;
          const row = gy * FOG_GRID;
          for (let gx = minGx; gx <= maxGx; gx++) {
            if (this.explored[row + gx]) continue;
            const wx = (gx + 0.5) * cellW;
            const dx = wx - a.pos.x;
            if (dx * dx + dy * dy <= rSq) {
              this.explored[row + gx] = 1;
            }
          }
        }
      }

      // Prune dead units from selection
      const aliveIds = new Set(
        allies
          .filter((a) => a.commanderId === this.myId && a.botUnitId)
          .map((a) => a.botUnitId),
      );
      for (const uid of [...this.selectedUnitIds]) {
        if (!aliveIds.has(uid)) this.selectedUnitIds.delete(uid);
      }

      // Center camera on our deployment zone on first view
      if (view.phase === "deployment" && view.deploymentZone && !this._didAutoFocus) {
        this._didAutoFocus = true;
        const z = view.deploymentZone;
        if (z.shape === "aabb" && z.min && z.max) {
          this.cam.x = (z.min.x + z.max.x) * 0.5;
          this.cam.y = (z.min.y + z.max.y) * 0.5;
        } else if (z.center) {
          this.cam.x = z.center.x;
          this.cam.y = z.center.y;
        }
        this.cam.zoom = 1.05;
      }

      this._updateHud();
    }

    onPing(ping) {
      if (!ping) return;
      this.pings.push({ ...ping, bornAt: performance.now(), ttl: 3800 });
      if (this.callbacks.onPingSfx) this.callbacks.onPingSfx();
    }

    showVictory(room, winningTeamId, factionStats) {
      const winner = room?.factions?.find((f) => f.id === winningTeamId);
      const nameEl = document.getElementById("cmd-victory-faction-name");
      if (nameEl) {
        nameEl.textContent = winner ? `${winner.name} CHIẾN THẮNG!` : "TRẬN ĐẤU KẾT THÚC";
        nameEl.style.color = winner ? winner.color : "#fae39c";
      }
      const statsMap = new Map((factionStats || []).map((s) => [s.teamId, s]));
      const tbl = document.getElementById("cmd-victory-table");
      if (tbl && room?.factions) {
        tbl.innerHTML = room.factions.map((f) => {
          const st = statsMap.get(f.id) || { alive: 0, total: f.usedBots || 0, kills: 0 };
          return `<div class="victory-row" style="--f-color:${f.color}"><strong>${f.name}</strong><span>Sống: ${st.alive}/${st.total} · Kills: ${st.kills}</span></div>`;
        }).join("");
      }
      document.getElementById("cmd-victory-modal")?.classList.remove("hidden");
    }

    /* ============================================================
       COORDINATE TRANSFORMS (World +Y UP <-> Screen +Y DOWN)
       ============================================================ */
    worldToScreen(wx, wy) {
      const w = this.canvas ? this.canvas.clientWidth : window.innerWidth;
      const h = this.canvas ? this.canvas.clientHeight : window.innerHeight;
      return {
        x: w * 0.5 + (wx - this.cam.x) * this.cam.zoom,
        y: h * 0.5 - (wy - this.cam.y) * this.cam.zoom,
      };
    }

    screenToWorld(sx, sy) {
      const w = this.canvas ? this.canvas.clientWidth : window.innerWidth;
      const h = this.canvas ? this.canvas.clientHeight : window.innerHeight;
      return {
        x: this.cam.x + (sx - w * 0.5) / this.cam.zoom,
        y: this.cam.y - (sy - h * 0.5) / this.cam.zoom,
      };
    }

    _worldToTerrain(wx, wy, tw, th) {
      return {
        x: (wx / this.mapW) * tw,
        y: (1 - wy / this.mapH) * th,
      };
    }

    /* ============================================================
       STATIC TERRAIN CACHE
       ============================================================ */
    _paintPlaceholderTerrain() {
      const ctx = this.terrainCanvas.getContext("2d");
      ctx.fillStyle = "#194358";
      ctx.fillRect(0, 0, 960, 960);
      ctx.fillStyle = "#6c8c3c";
      ctx.fillRect(28, 28, 904, 904);
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.lineWidth = 1;
      for (let i = 0; i <= 960; i += 64) {
        ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 960); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(960, i); ctx.stroke();
      }
    }

    _renderTerrainCache(layout) {
      const tw = this.terrainCanvas.width;
      const th = this.terrainCanvas.height;
      const ctx = this.terrainCanvas.getContext("2d");
      const scaleX = tw / (layout.width || 960);
      const scaleY = th / (layout.height || 960);

      // Ocean base
      ctx.fillStyle = "#205975";
      ctx.fillRect(0, 0, tw, th);

      const shore = (layout.shoreInset || 16);
      const grass = (layout.grassInset || 8);

      // Beach
      ctx.fillStyle = "#d4be8a";
      ctx.fillRect(shore * scaleX, shore * scaleY, (layout.width - shore * 2) * scaleX, (layout.height - shore * 2) * scaleY);

      // Grass
      const gInset = shore + grass;
      ctx.fillStyle = layout.mapName === "desert" ? "#c2a15f" : layout.mapName === "woods" ? "#4e7a34" : layout.mapName === "savannah" ? "#7e9647" : "#6f9642";
      ctx.fillRect(gInset * scaleX, gInset * scaleY, (layout.width - gInset * 2) * scaleX, (layout.height - gInset * 2) * scaleY);

      // Subtle grid lines
      ctx.strokeStyle = "rgba(0, 0, 0, 0.06)";
      ctx.lineWidth = 1;
      for (let p = 64; p < layout.width; p += 64) {
        const sx = p * scaleX;
        const sy = p * scaleY;
        ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, th); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, sy); ctx.lineTo(tw, sy); ctx.stroke();
      }

      // Ground patches
      for (const gp of layout.groundPatches || []) {
        const b = gp.bound;
        if (!b || !b.min || !b.max) continue;
        const p1 = this._worldToTerrain(b.min.x, b.max.y, tw, th);
        const p2 = this._worldToTerrain(b.max.x, b.min.y, tw, th);
        ctx.fillStyle = colorIntToHex(gp.color, "#5c7a38");
        ctx.fillRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y);
      }

      // Rivers
      for (const r of layout.rivers || []) {
        const pts = r.points || [];
        if (pts.length < 2) continue;
        ctx.save();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const p = this._worldToTerrain(pts[i].x, pts[i].y, tw, th);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        if (r.looped) ctx.closePath();
        ctx.strokeStyle = "#cfb47c";
        ctx.lineWidth = (r.width || 12) * scaleX + 8;
        ctx.stroke();
        ctx.strokeStyle = "#2b7fa3";
        ctx.lineWidth = (r.width || 12) * scaleX;
        ctx.stroke();
        if (r.looped) {
          ctx.fillStyle = "#2b7fa3";
          ctx.fill();
        }
        ctx.restore();
      }

      // Static map objects (buildings, bunkers, bridges, trees, rocks, bushes)
      for (const o of layout.objects || []) {
        const p = this._worldToTerrain(o.pos.x, o.pos.y, tw, th);
        const t = String(o.type || "");
        const s = Number(o.scale || 1);
        if (t.includes("bunker") || t.includes("structure")) {
          ctx.fillStyle = "rgba(38, 42, 48, 0.72)";
          ctx.fillRect(p.x - 8 * s, p.y - 8 * s, 16 * s, 16 * s);
          ctx.strokeStyle = "rgba(255,255,255,0.22)";
          ctx.lineWidth = 1;
          ctx.strokeRect(p.x - 8 * s, p.y - 8 * s, 16 * s, 16 * s);
        } else if (t.includes("bridge")) {
          ctx.fillStyle = "#8d6e4c";
          ctx.fillRect(p.x - 11 * s, p.y - 5 * s, 22 * s, 10 * s);
        } else if (t.includes("building") || t.includes("house") || t.includes("mansion") || t.includes("warehouse") || t.includes("barn") || t.includes("shack") || t.includes("bank") || t.includes("police") || t.includes("hut") || t.includes("saloon") || t.includes("cabin") || t.includes("gazebo") || t.includes("greenhouse") || t.includes("club")) {
          ctx.fillStyle = "rgba(92, 68, 52, 0.85)";
          ctx.fillRect(p.x - 9 * s, p.y - 7 * s, 18 * s, 14 * s);
          ctx.strokeStyle = "rgba(20, 14, 10, 0.65)";
          ctx.lineWidth = 1.2;
          ctx.strokeRect(p.x - 9 * s, p.y - 7 * s, 18 * s, 14 * s);
        } else if (t.includes("tree")) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4.2 * s, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(38, 72, 28, 0.72)";
          ctx.fill();
        } else if (t.includes("bush")) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 3.0 * s, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(48, 96, 36, 0.72)";
          ctx.fill();
        } else if (t.includes("stone") || t.includes("rock")) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 3.2 * s, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(110, 118, 126, 0.85)";
          ctx.fill();
        }
      }

      // Place names
      ctx.save();
      ctx.font = "700 11px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const pl of layout.places || []) {
        const p = this._worldToTerrain(pl.pos.x, pl.pos.y, tw, th);
        ctx.fillStyle = "rgba(0,0,0,0.6)";
        ctx.fillText(pl.name, p.x + 1, p.y + 1);
        ctx.fillStyle = "rgba(255,255,255,0.72)";
        ctx.fillText(pl.name, p.x, p.y);
      }
      ctx.restore();
    }

    /* ============================================================
       HUD, CONTROL GROUPS & FILTER CHIPS
       ============================================================ */
    _updateHud() {
      const v = this.view;
      if (!v) return;

      const phasePill = document.getElementById("cmd-phase-pill");
      const mainClock = document.getElementById("cmd-main-clock");
      const gasInfo = document.getElementById("cmd-gas-info");
      const deployBanner = document.getElementById("cmd-deploy-banner");

      if (v.phase === "deployment") {
        phasePill.textContent = "DÀN TRẬN";
        phasePill.classList.remove("combat");
        mainClock.textContent = fmtClock(v.deployTimeLeft);
        gasInfo.textContent = "Đặt đội hình trước giờ G";
        deployBanner?.classList.remove("hidden");
        const totalCmds = this.room?.playerCount || 2;
        const readyCnt = (v.readyCommanders || []).length;
        const rcEl = document.getElementById("cmd-ready-count");
        if (rcEl) rcEl.textContent = `${readyCnt}/${totalCmds}`;
        const rb = document.getElementById("btn-cmd-deploy-ready");
        if (rb) rb.style.opacity = this._myReady ? "0.72" : "1";
      } else {
        phasePill.textContent = v.over ? "KẾT THÚC" : "CHIẾN ĐẤU";
        phasePill.classList.add("combat");
        mainClock.textContent = fmtClock(v.startedTime || v.timeRunning || 0);
        gasInfo.textContent = v.gas?.mode === 2 ? "Bo đang thu!" : v.gas?.mode === 1 ? "Bo chuẩn bị thu" : "Vùng an toàn";
        deployBanner?.classList.add("hidden");
      }

      // Faction alive chips
      const hud = document.getElementById("cmd-factions-hud");
      if (hud && this.room?.factions) {
        const statsMap = new Map((v.factionStats || []).map((s) => [s.teamId, s]));
        hud.innerHTML = this.room.factions.map((f) => {
          const st = statsMap.get(f.id) || { alive: 0, total: f.usedBots || 0, kills: 0 };
          const isMine = f.id === v.factionId;
          return `<div class="cmd-faction-chip" style="--f-color:${f.color}${isMine ? ";border-color:rgba(250,227,156,0.75)" : ""}">
            <span>${f.name}${isMine ? " (Bạn)" : ""}</span>
            <span>Sống: ${st.alive}/${st.total}</span>
            <span>Kills: ${st.kills}</span>
          </div>`;
        }).join("");
      }

      // Selection count + Filter chips
      const selEl = document.getElementById("cmd-selected-count");
      if (selEl) selEl.textContent = `${this.selectedUnitIds.size} quân đang chọn`;

      const chipsBox = document.getElementById("cmd-filter-chips");
      if (chipsBox) {
        const myAllies = (v.allies || []).filter((a) => a.commanderId === this.myId && a.botUnitId);
        const byBase = new Map();
        let scopeCnt = 0;
        for (const a of myAllies) {
          const base = String(a.botLabel || a.name || "Bot").replace(/_\d+$/, "");
          byBase.set(base, (byBase.get(base) || 0) + 1);
          if (scopeIsOp(a.scope)) scopeCnt++;
        }
        const btns = [`<button class="cmd-filter-btn" data-flt="__all">Tất cả (${myAllies.length})</button>`];
        for (const [label, cnt] of byBase.entries()) {
          btns.push(`<button class="cmd-filter-btn" data-flt="${label}">${label} (${cnt})</button>`);
        }
        if (scopeCnt > 0) {
          btns.push(`<button class="cmd-filter-btn scope" data-flt="__scope">🔭 Ống ngắm 4x+ (${scopeCnt})</button>`);
        }
        chipsBox.innerHTML = btns.join("");
        chipsBox.querySelectorAll("[data-flt]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const key = btn.dataset.flt;
            this.selectedUnitIds.clear();
            for (const a of myAllies) {
              const base = String(a.botLabel || a.name || "Bot").replace(/_\d+$/, "");
              if (key === "__all" || (key === "__scope" && scopeIsOp(a.scope)) || base === key) {
                this.selectedUnitIds.add(a.botUnitId);
              }
            }
            this._updateHud();
            if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
          });
        });
      }
    }

    _updateControlGroupButtons() {
      document.querySelectorAll("#cmd-groups-bar .cg-btn").forEach((btn) => {
        const num = Number(btn.dataset.cg);
        const cnt = (this.controlGroups[num] || []).length;
        btn.classList.toggle("has-units", cnt > 0);
        btn.title = cnt > 0 ? `Nhóm ${num}: ${cnt} quân (Ctrl+${num} ghi đè)` : `Nhóm ${num} trống (Ctrl+${num} để lưu)`;
      });
    }

    /* ============================================================
       COMMAND ISSUANCE & RADIAL WHEEL
       ============================================================ */
    _issueMoveOrDeploy(wx, wy, stance = "attack_move") {
      if (!this.view || this.selectedUnitIds.size === 0) return;
      const unitIds = [...this.selectedUnitIds];

      if (this.view.phase === "deployment") {
        const n = unitIds.length;
        const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
        const placements = unitIds.map((uid, i) => {
          const r = Math.floor(i / cols);
          const c = i % cols;
          const offX = (c - (cols - 1) * 0.5) * 6.0;
          const offY = (r - (Math.ceil(n / cols) - 1) * 0.5) * 6.0;
          return { botUnitId: uid, x: Math.round((wx + offX) * 10) / 10, y: Math.round((wy + offY) * 10) / 10 };
        });
        if (this.callbacks.sendWs) {
          this.callbacks.sendWs({ type: "commander_deploy", placements });
        }
        this.ripples.push({ x: wx, y: wy, color: "#fae39c", bornAt: performance.now(), ttl: 650, maxR: 26 });
        return;
      }

      const order = {
        orderId: this.orderSeq++,
        stance,
        x: Math.round(wx * 10) / 10,
        y: Math.round(wy * 10) / 10,
        radius: stance === "hold" ? 14 : 10,
      };
      if (this.callbacks.onIssueOrder) {
        this.callbacks.onIssueOrder({ unitIds, order });
      }
      if (stance !== "free") {
        this.ripples.push({
          x: wx,
          y: wy,
          color: STANCE_COLORS[stance] || "#fae39c",
          bornAt: performance.now(),
          ttl: 850,
          maxR: stance === "hold" ? 22 : 30,
          label: STANCE_LABELS[stance],
        });
      }
    }

    openRadial(clientX, clientY, worldX, worldY) {
      const wheel = document.getElementById("cmd-radial-wheel");
      if (!wheel) return;
      const isOrderMode = this.view?.phase === "combat" && this.selectedUnitIds.size > 0;
      this.radial = {
        open: true,
        mode: isOrderMode ? "order" : "ping",
        screenX: clientX,
        screenY: clientY,
        worldX,
        worldY,
        hoverDir: null,
      };
      wheel.style.left = `${Math.max(130, Math.min(window.innerWidth - 130, clientX))}px`;
      wheel.style.top = `${Math.max(130, Math.min(window.innerHeight - 130, clientY))}px`;

      if (isOrderMode) {
        document.getElementById("rad-center-lbl").textContent = "LỆNH";
        document.getElementById("rad-top-lbl").textContent = "Tấn Công";
        document.getElementById("rad-top-sub").textContent = "Attack-Move";
        document.getElementById("rad-right-lbl").textContent = "Hành Quân Gấp";
        document.getElementById("rad-right-sub").textContent = "Force March";
        document.getElementById("rad-bottom-lbl").textContent = "Cố Thủ";
        document.getElementById("rad-bottom-sub").textContent = "Hold Position";
        document.getElementById("rad-left-lbl").textContent = "Tự Do";
        document.getElementById("rad-left-sub").textContent = "Auto AI";
      } else {
        document.getElementById("rad-center-lbl").textContent = "PING";
        document.getElementById("rad-top-lbl").textContent = "Tấn Công";
        document.getElementById("rad-top-sub").textContent = "Báo mục tiêu";
        document.getElementById("rad-right-lbl").textContent = "Cần Trinh Sát";
        document.getElementById("rad-right-sub").textContent = "Soi tầm nhìn";
        document.getElementById("rad-bottom-lbl").textContent = "Tập Kết";
        document.getElementById("rad-bottom-sub").textContent = "Hội quân";
        document.getElementById("rad-left-lbl").textContent = "Nguy Hiểm";
        document.getElementById("rad-left-sub").textContent = "Cảnh báo địch";
      }
      wheel.classList.remove("hidden");
    }

    closeRadial() {
      this.radial.open = false;
      document.getElementById("cmd-radial-wheel")?.classList.add("hidden");
    }

    _executeRadialDir(dir) {
      const { mode, worldX, worldY } = this.radial;
      this.closeRadial();
      if (!dir) return;
      if (mode === "order") {
        const stanceMap = { top: "attack_move", right: "force_march", bottom: "hold", left: "free" };
        this._issueMoveOrDeploy(worldX, worldY, stanceMap[dir] || "attack_move");
      } else {
        const pingMap = { top: "attack", right: "scout", bottom: "rally", left: "danger" };
        if (this.callbacks.sendWs) {
          this.callbacks.sendWs({ type: "commander_ping", kind: pingMap[dir] || "rally", x: worldX, y: worldY });
        }
      }
    }

    /* ============================================================
       INPUT LISTENERS
       ============================================================ */
    _bindEvents() {
      window.addEventListener("resize", () => { if (this.active) this._resize(); });

      window.addEventListener("keydown", (e) => {
        if (!this.active) return;
        const tag = e.target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        const k = e.key.toLowerCase();
        if (k === " ") { this.spaceHeld = true; return; }
        this.keysDown.add(k);

        if (k === "escape") {
          this.closeRadial();
          this.selectedUnitIds.clear();
          this._updateHud();
        } else if (e.ctrlKey && k === "a") {
          e.preventDefault();
          this.selectedUnitIds.clear();
          for (const a of this.view?.allies || []) {
            if (a.commanderId === this.myId && a.botUnitId) this.selectedUnitIds.add(a.botUnitId);
          }
          this._updateHud();
        } else if (["1", "2", "3", "4", "5"].includes(k)) {
          const num = Number(k);
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            this.controlGroups[num] = [...this.selectedUnitIds];
            this._updateControlGroupButtons();
          } else {
            this._recallControlGroup(num);
          }
        }
      });

      window.addEventListener("keyup", (e) => {
        const k = e.key.toLowerCase();
        if (k === " ") this.spaceHeld = false;
        this.keysDown.delete(k);
      });

      if (this.canvas) {
        this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

        this.canvas.addEventListener("pointerdown", (e) => {
          if (!this.active) return;
          const rect = this.canvas.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          const w = this.screenToWorld(sx, sy);

          if (e.button === 2) {
            this.openRadial(e.clientX, e.clientY, w.x, w.y);
            return;
          }
          if (this.radial.open && e.button === 0) {
            this.closeRadial();
            return;
          }
          if (e.button === 1 || (e.button === 0 && this.spaceHeld)) {
            this.dragMode = "pan";
            this.dragStart = { x: e.clientX, y: e.clientY };
            this.panCamStart = { x: this.cam.x, y: this.cam.y };
            return;
          }
          if (e.button === 0) {
            this.dragMode = "box";
            this.dragStart = { x: sx, y: sy };
            this.dragCur = { x: sx, y: sy };
          }
        });

        window.addEventListener("pointermove", (e) => {
          if (!this.active) return;
          if (this.dragMode === "pan") {
            const dx = e.clientX - this.dragStart.x;
            const dy = e.clientY - this.dragStart.y;
            this.cam.x = this.panCamStart.x - dx / this.cam.zoom;
            this.cam.y = this.panCamStart.y + dy / this.cam.zoom;
            this._clampCam();
          } else if (this.dragMode === "box") {
            const rect = this.canvas.getBoundingClientRect();
            this.dragCur = { x: e.clientX - rect.left, y: e.clientY - rect.top };
          }
        });

        window.addEventListener("pointerup", (e) => {
          if (!this.active || !this.dragMode) return;
          if (this.dragMode === "pan") {
            this.dragMode = null;
            return;
          }
          if (this.dragMode === "box") {
            const dx = this.dragCur.x - this.dragStart.x;
            const dy = this.dragCur.y - this.dragStart.y;
            const dist = Math.hypot(dx, dy);
            if (dist > 6) {
              this._boxSelect(this.dragStart.x, this.dragStart.y, this.dragCur.x, this.dragCur.y, e.shiftKey);
            } else {
              this._handleLeftClick(this.dragStart.x, this.dragStart.y, e.shiftKey);
            }
            this.dragMode = null;
          }
        });

        this.canvas.addEventListener("wheel", (e) => {
          if (!this.active) return;
          e.preventDefault();
          const rect = this.canvas.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          const before = this.screenToWorld(sx, sy);
          const factor = e.deltaY < 0 ? 1.14 : 0.88;
          this.cam.zoom = Math.max(this.cam.minZoom, Math.min(this.cam.maxZoom, this.cam.zoom * factor));
          const after = this.screenToWorld(sx, sy);
          this.cam.x += before.x - after.x;
          this.cam.y += before.y - after.y;
          this._clampCam();
        }, { passive: false });
      }

      // Radial wheel slice clicks
      document.querySelectorAll("#cmd-radial-wheel .radial-slice").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this._executeRadialDir(btn.dataset.rdir);
        });
      });

      // Minimap jump / drag
      if (this.minimap) {
        const jumpFromEvent = (e) => {
          const rect = this.minimap.getBoundingClientRect();
          const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
          this.cam.x = nx * this.mapW;
          this.cam.y = (1 - ny) * this.mapH;
          this._clampCam();
        };
        this.minimap.addEventListener("pointerdown", (e) => {
          this.dragMode = "minimap";
          jumpFromEvent(e);
        });
        window.addEventListener("pointermove", (e) => {
          if (this.dragMode === "minimap") jumpFromEvent(e);
        });
        window.addEventListener("pointerup", () => {
          if (this.dragMode === "minimap") this.dragMode = null;
        });
      }

      // Deployment presets + ready
      document.querySelectorAll("[data-deploy-preset]").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (this.callbacks.sendWs) {
            this.callbacks.sendWs({ type: "commander_deploy", preset: btn.dataset.deployPreset });
          }
          if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
        });
      });
      document.getElementById("btn-cmd-deploy-ready")?.addEventListener("click", () => {
        this._myReady = !this._myReady;
        if (this.callbacks.sendWs) {
          this.callbacks.sendWs({ type: "commander_deploy_ready", ready: this._myReady });
        }
        this._updateHud();
      });

      // Control group buttons
      document.querySelectorAll("#cmd-groups-bar .cg-btn").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          const num = Number(btn.dataset.cg);
          if (e.ctrlKey) {
            this.controlGroups[num] = [...this.selectedUnitIds];
            this._updateControlGroupButtons();
          } else {
            this._recallControlGroup(num);
          }
        });
      });
    }

    _recallControlGroup(num) {
      const ids = this.controlGroups[num] || [];
      if (!ids.length) return;
      this.selectedUnitIds = new Set(ids);
      const now = performance.now();
      if (this.lastGroupTap.num === num && now - this.lastGroupTap.ts < 350) {
        const allies = (this.view?.allies || []).filter((a) => this.selectedUnitIds.has(a.botUnitId));
        if (allies.length) {
          this.cam.x = allies.reduce((s, a) => s + a.pos.x, 0) / allies.length;
          this.cam.y = allies.reduce((s, a) => s + a.pos.y, 0) / allies.length;
          this._clampCam();
        }
      }
      this.lastGroupTap = { num, ts: now };
      this._updateHud();
    }

    _boxSelect(x1, y1, x2, y2, additive) {
      const minX = Math.min(x1, x2);
      const maxX = Math.max(x1, x2);
      const minY = Math.min(y1, y2);
      const maxY = Math.max(y1, y2);
      if (!additive) this.selectedUnitIds.clear();
      for (const a of this.view?.allies || []) {
        if (a.commanderId !== this.myId || !a.botUnitId) continue;
        const sc = this.worldToScreen(a.pos.x, a.pos.y);
        if (sc.x >= minX && sc.x <= maxX && sc.y >= minY && sc.y <= maxY) {
          this.selectedUnitIds.add(a.botUnitId);
        }
      }
      this._updateHud();
      if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
    }

    _handleLeftClick(sx, sy, additive) {
      const w = this.screenToWorld(sx, sy);
      const hitRadPx = 14;
      let hit = null;
      let bestDist = hitRadPx;
      for (const a of this.view?.allies || []) {
        if (a.commanderId !== this.myId || !a.botUnitId) continue;
        const sc = this.worldToScreen(a.pos.x, a.pos.y);
        const d = Math.hypot(sc.x - sx, sc.y - sy);
        if (d < bestDist) { bestDist = d; hit = a; }
      }

      if (hit) {
        const now = performance.now();
        if (this.lastClickUnit.id === hit.botUnitId && now - this.lastClickUnit.ts < 350) {
          // Double-click selects all my bots with same base label
          const base = String(hit.botLabel || hit.name || "").replace(/_\d+$/, "");
          if (!additive) this.selectedUnitIds.clear();
          for (const a of this.view?.allies || []) {
            if (a.commanderId === this.myId && a.botUnitId && String(a.botLabel || a.name || "").replace(/_\d+$/, "") === base) {
              this.selectedUnitIds.add(a.botUnitId);
            }
          }
        } else {
          if (!additive) this.selectedUnitIds.clear();
          this.selectedUnitIds.add(hit.botUnitId);
        }
        this.lastClickUnit = { id: hit.botUnitId, ts: now };
        this._updateHud();
        if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
        return;
      }

      // Empty ground click with units selected -> quick Attack-Move (or Deploy move during deployment)
      if (this.selectedUnitIds.size > 0) {
        this._issueMoveOrDeploy(w.x, w.y, "attack_move");
      }
    }

    _resize() {
      if (!this.canvas) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
      this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    _clampCam() {
      this.cam.x = Math.max(-80, Math.min(this.mapW + 80, this.cam.x));
      this.cam.y = Math.max(-80, Math.min(this.mapH + 80, this.cam.y));
    }

    /* ============================================================
       60FPS RENDER LOOP
       ============================================================ */
    _startLoop() {
      if (this._rafId) cancelAnimationFrame(this._rafId);
      this._lastFrameTs = performance.now();
      const tick = (ts) => {
        if (!this.active) return;
        const dt = Math.min(0.05, (ts - this._lastFrameTs) / 1000);
        this._lastFrameTs = ts;
        this._stepCamera(dt);
        this._renderMain(ts);
        this._renderMinimap();
        this._rafId = requestAnimationFrame(tick);
      };
      this._rafId = requestAnimationFrame(tick);
    }

    _stepCamera(dt) {
      const speed = 460 / this.cam.zoom;
      let moved = false;
      if (this.keysDown.has("w") || this.keysDown.has("arrowup")) { this.cam.y += speed * dt; moved = true; }
      if (this.keysDown.has("s") || this.keysDown.has("arrowdown")) { this.cam.y -= speed * dt; moved = true; }
      if (this.keysDown.has("a") || this.keysDown.has("arrowleft")) { this.cam.x -= speed * dt; moved = true; }
      if (this.keysDown.has("d") || this.keysDown.has("arrowright")) { this.cam.x += speed * dt; moved = true; }
      if (moved) this._clampCam();
    }

    _renderFogCanvas() {
      const fw = this.fogCanvas.width;
      const fh = this.fogCanvas.height;
      const fctx = this.fogCtx;

      // Layer 1: deep unexplored shroud
      fctx.globalCompositeOperation = "source-over";
      fctx.clearRect(0, 0, fw, fh);
      fctx.fillStyle = "rgba(4, 8, 15, 0.88)";
      fctx.fillRect(0, 0, fw, fh);

      // Layer 2: explored memory cells (dimmed terrain, zero enemies)
      fctx.globalCompositeOperation = "destination-out";
      const cw = fw / FOG_GRID;
      const ch = fh / FOG_GRID;
      fctx.fillStyle = "rgba(0,0,0,0.44)";
      for (let gy = 0; gy < FOG_GRID; gy++) {
        const row = gy * FOG_GRID;
        const dy = fh - (gy + 1) * ch;
        for (let gx = 0; gx < FOG_GRID; gx++) {
          if (this.explored[row + gx]) {
            fctx.fillRect(gx * cw, dy, cw + 0.5, ch + 0.5);
          }
        }
      }

      // Layer 3: active scope-driven vision circles (punch fully transparent with feathered edge)
      const allies = this.view?.allies || [];
      const sx = fw / this.mapW;
      const sy = fh / this.mapH;
      for (let i = 0; i < allies.length; i++) {
        const a = allies[i];
        if (!a || (a.health <= 0 && !a.downed)) continue;
        const radPx = (a.visionRad || 38) * sx;
        const cx = a.pos.x * sx;
        const cy = fh - a.pos.y * sy;
        const grad = fctx.createRadialGradient(cx, cy, radPx * 0.88, cx, cy, radPx);
        grad.addColorStop(0, "rgba(0,0,0,1)");
        grad.addColorStop(1, "rgba(0,0,0,0)");
        fctx.fillStyle = grad;
        fctx.beginPath();
        fctx.arc(cx, cy, radPx, 0, Math.PI * 2);
        fctx.fill();
      }
      fctx.globalCompositeOperation = "source-over";
    }

    _renderMain(now) {
      const ctx = this.ctx;
      if (!ctx) return;
      const w = this.canvas.clientWidth;
      const h = this.canvas.clientHeight;
      ctx.fillStyle = "#08121e";
      ctx.fillRect(0, 0, w, h);

      const tl = this.worldToScreen(0, this.mapH);
      const br = this.worldToScreen(this.mapW, 0);
      const drawW = br.x - tl.x;
      const drawH = br.y - tl.y;

      // 1. Cached terrain
      ctx.drawImage(this.terrainCanvas, tl.x, tl.y, drawW, drawH);

      // 2. 3-Layer Fog of War
      this._renderFogCanvas();
      ctx.drawImage(this.fogCanvas, tl.x, tl.y, drawW, drawH);

      const v = this.view;
      if (!v) return;

      // 3. Deployment Zone highlight during 2-min setup phase
      if (v.phase === "deployment" && v.deploymentZone) {
        const z = v.deploymentZone;
        ctx.save();
        const pulse = 0.20 + Math.sin(now / 360) * 0.06;
        ctx.fillStyle = `rgba(250, 227, 156, ${pulse})`;
        ctx.strokeStyle = "#fae39c";
        ctx.lineWidth = 2.5;
        ctx.setLineDash([10, 6]);
        if (z.shape === "aabb" && z.min && z.max) {
          const p1 = this.worldToScreen(z.min.x, z.max.y);
          const p2 = this.worldToScreen(z.max.x, z.min.y);
          ctx.fillRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y);
          ctx.strokeRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y);
        } else if (z.center && z.rad) {
          const c = this.worldToScreen(z.center.x, z.center.y);
          ctx.beginPath();
          ctx.arc(c.x, c.y, z.rad * this.cam.zoom, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }

      // 4. Visible Smokes & Airdrops
      for (const sm of v.smokes || []) {
        const p = this.worldToScreen(sm.pos.x, sm.pos.y);
        ctx.beginPath();
        ctx.arc(p.x, p.y, sm.rad * this.cam.zoom, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(210, 220, 230, 0.36)";
        ctx.fill();
      }
      for (const ad of v.airdrops || []) {
        const p = this.worldToScreen(ad.pos.x, ad.pos.y);
        ctx.save();
        ctx.fillStyle = ad.landed ? "#f59e0b" : "#38bdf8";
        ctx.strokeStyle = "#0b0f19";
        ctx.lineWidth = 2;
        ctx.fillRect(p.x - 6, p.y - 6, 12, 12);
        ctx.strokeRect(p.x - 6, p.y - 6, 12, 12);
        ctx.restore();
      }

      // 5. Gas / Red Zone overlay
      if (v.gas && v.gas.mode > 0) {
        const gc = this.worldToScreen(v.gas.currentPos.x, v.gas.currentPos.y);
        const gr = v.gas.currentRad * this.cam.zoom;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, w, h);
        ctx.arc(gc.x, gc.y, Math.max(1, gr), 0, Math.PI * 2, true);
        ctx.fillStyle = "rgba(239, 68, 68, 0.24)";
        ctx.fill("evenodd");
        ctx.beginPath();
        ctx.arc(gc.x, gc.y, Math.max(1, gr), 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(248, 113, 113, 0.85)";
        ctx.lineWidth = 2;
        ctx.stroke();

        const nc = this.worldToScreen(v.gas.posNew.x, v.gas.posNew.y);
        ctx.beginPath();
        ctx.arc(nc.x, nc.y, Math.max(1, v.gas.radNew * this.cam.zoom), 0, Math.PI * 2);
        ctx.setLineDash([8, 6]);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.72)";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
      }

      // 6. Order path lines for allied bots
      const allies = v.allies || [];
      for (const a of allies) {
        if (!a.order) continue;
        const p1 = this.worldToScreen(a.pos.x, a.pos.y);
        const p2 = this.worldToScreen(a.order.x, a.order.y);
        const col = STANCE_COLORS[a.order.stance] || "#fae39c";
        ctx.save();
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = col;
        ctx.globalAlpha = a.commanderId === this.myId ? 0.72 : 0.34;
        ctx.lineWidth = a.commanderId === this.myId ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p2.x, p2.y, a.order.stance === "hold" ? 6 : 4, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
        ctx.restore();
      }

      // 7. Allied units
      const myFactionColor = FACTION_COLORS[(v.factionId - 1) % FACTION_COLORS.length] || "#3b82f6";
      for (const a of allies) {
        const p = this.worldToScreen(a.pos.x, a.pos.y);
        const isMine = a.commanderId === this.myId;
        const isSel = isMine && this.selectedUnitIds.has(a.botUnitId);
        const r = Math.max(4.5, Math.min(11, 5.2 * Math.sqrt(this.cam.zoom)));

        // Subtle OP Scope radar ring
        if (scopeIsOp(a.scope)) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 5 + Math.sin(now / 260) * 1.8, 0, Math.PI * 2);
          ctx.strokeStyle = "rgba(78, 242, 228, 0.35)";
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        // Selection ring
        if (isSel) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 3.5, 0, Math.PI * 2);
          ctx.strokeStyle = "#fae39c";
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }

        // Body dot
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = a.downed ? "#f59e0b" : (isMine ? "#0ac8b9" : myFactionColor);
        ctx.fill();
        ctx.strokeStyle = isSel ? "#fff" : "#070d16";
        ctx.lineWidth = 1.4;
        ctx.stroke();

        // Aim tick
        if (a.dir) {
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x + a.dir.x * (r + 5), p.y - a.dir.y * (r + 5));
          ctx.strokeStyle = "rgba(255,255,255,0.85)";
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }

        // HP bar when zoomed or injured
        if (this.cam.zoom >= 0.8 || a.health < 99) {
          const bw = 18;
          ctx.fillStyle = "rgba(0,0,0,0.68)";
          ctx.fillRect(p.x - bw * 0.5, p.y - r - 6, bw, 3);
          ctx.fillStyle = a.downed ? "#f59e0b" : "#10b981";
          ctx.fillRect(p.x - bw * 0.5, p.y - r - 6, bw * Math.max(0, Math.min(1, a.health / 100)), 3);
        }

        // Scope badge (4x / 8x / 15x)
        const sLbl = scopeShortLabel(a.scope);
        if (scopeIsOp(a.scope)) {
          ctx.font = "900 9px 'Segoe UI', sans-serif";
          ctx.textAlign = "center";
          ctx.fillStyle = "#4ef2e4";
          ctx.fillText(sLbl, p.x, p.y + r + 9);
        }
      }

      // 8. Visible Enemies (ONLY server-revealed inside Fog of War!)
      for (const e of v.visibleEnemies || []) {
        const p = this.worldToScreen(e.pos.x, e.pos.y);
        const r = Math.max(4.5, Math.min(11, 5.2 * Math.sqrt(this.cam.zoom)));

        if (e.recentlyFired) {
          const flashR = r + 5 + Math.sin(now / 70) * 3;
          ctx.beginPath();
          ctx.arc(p.x, p.y, flashR, 0, Math.PI * 2);
          ctx.strokeStyle = "rgba(250, 204, 21, 0.9)";
          ctx.lineWidth = 1.8;
          ctx.stroke();
        }

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(Math.PI * 0.25);
        ctx.fillStyle = e.downed ? "#fb923c" : "#ef4444";
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 1.2;
        ctx.fillRect(-r * 0.85, -r * 0.85, r * 1.7, r * 1.7);
        ctx.strokeRect(-r * 0.85, -r * 0.85, r * 1.7, r * 1.7);
        ctx.restore();

        const bw = 18;
        ctx.fillStyle = "rgba(0,0,0,0.72)";
        ctx.fillRect(p.x - bw * 0.5, p.y - r - 6, bw, 3);
        ctx.fillStyle = "#ef4444";
        ctx.fillRect(p.x - bw * 0.5, p.y - r - 6, bw * Math.max(0, Math.min(1, e.health / 100)), 3);
      }

      // 9. Ripples & Team Tactical Pings
      this.ripples = this.ripples.filter((rp) => now - rp.bornAt < rp.ttl);
      for (const rp of this.ripples) {
        const t = (now - rp.bornAt) / rp.ttl;
        const p = this.worldToScreen(rp.x, rp.y);
        ctx.save();
        ctx.globalAlpha = 1 - t;
        ctx.strokeStyle = rp.color;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4 + t * (rp.maxR || 28), 0, Math.PI * 2);
        ctx.stroke();
        if (rp.label) {
          ctx.font = "900 10px 'Segoe UI', sans-serif";
          ctx.textAlign = "center";
          ctx.fillStyle = rp.color;
          ctx.fillText(rp.label, p.x, p.y - 12 - t * 10);
        }
        ctx.restore();
      }

      this.pings = this.pings.filter((pg) => now - pg.bornAt < pg.ttl);
      for (const pg of this.pings) {
        const meta = PING_META[pg.kind] || PING_META.rally;
        const t = (now - pg.bornAt) / pg.ttl;
        const p = this.worldToScreen(pg.x, pg.y);
        const pulse = (t * 3) % 1;
        ctx.save();
        ctx.globalAlpha = 1 - t * 0.7;
        ctx.strokeStyle = meta.color;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 8 + pulse * 30, 0, Math.PI * 2);
        ctx.stroke();
        ctx.font = "900 11px 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        ctx.fillStyle = meta.color;
        ctx.fillText(`${meta.label} (${pg.from})`, p.x, p.y - 16);
        ctx.restore();
      }

      // 10. Marquee selection box
      if (this.dragMode === "box") {
        const x = Math.min(this.dragStart.x, this.dragCur.x);
        const y = Math.min(this.dragStart.y, this.dragCur.y);
        const bw = Math.abs(this.dragCur.x - this.dragStart.x);
        const bh = Math.abs(this.dragCur.y - this.dragStart.y);
        if (bw > 4 || bh > 4) {
          ctx.fillStyle = "rgba(78, 242, 228, 0.14)";
          ctx.strokeStyle = "#4ef2e4";
          ctx.lineWidth = 1.6;
          ctx.fillRect(x, y, bw, bh);
          ctx.strokeRect(x, y, bw, bh);
        }
      }
    }

    _renderMinimap() {
      if (!this.mctx || !this.minimap) return;
      const mw = this.minimap.width;
      const mh = this.minimap.height;
      const ctx = this.mctx;
      ctx.drawImage(this.terrainCanvas, 0, 0, mw, mh);
      ctx.drawImage(this.fogCanvas, 0, 0, mw, mh);

      const v = this.view;
      if (!v) return;
      const sx = mw / this.mapW;
      const sy = mh / this.mapH;

      if (v.gas && v.gas.mode > 0) {
        ctx.beginPath();
        ctx.arc(v.gas.currentPos.x * sx, mh - v.gas.currentPos.y * sy, Math.max(1, v.gas.currentRad * sx), 0, Math.PI * 2);
        ctx.strokeStyle = "#f87171";
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      for (const a of v.allies || []) {
        ctx.fillStyle = a.commanderId === this.myId ? "#4ef2e4" : "#3b82f6";
        ctx.fillRect(a.pos.x * sx - 1.5, mh - a.pos.y * sy - 1.5, 3, 3);
      }
      for (const e of v.visibleEnemies || []) {
        ctx.fillStyle = "#ef4444";
        ctx.fillRect(e.pos.x * sx - 2, mh - e.pos.y * sy - 2, 4, 4);
      }

      // Viewport rectangle
      const tl = this.screenToWorld(0, 0);
      const br = this.screenToWorld(this.canvas.clientWidth, this.canvas.clientHeight);
      ctx.strokeStyle = "#fae39c";
      ctx.lineWidth = 1.2;
      ctx.strokeRect(tl.x * sx, mh - tl.y * sy, (br.x - tl.x) * sx, (tl.y - br.y) * sy);
    }
  }

  window.CommanderMap = new CommanderMapController();
})();
