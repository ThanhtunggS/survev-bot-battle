// Commander 2.0 — Seamless 3-Tier Zoom & Embedded Field Commander (`renderer/commanderMap.js`)
// Tier 1 (< 1.25x): Strategic Satellite View — RoK Squad Cluster Banners & Fog of War
// Tier 2 (1.25x - 3.6x): Tactical HD Field View (2048px) — Interpolated 60fps mini soldiers
// Tier 3 (Live Spectate): Embedded Survev WebGL 60fps + 1:1 Transparent Tactical Overlay
// Controls: Left = Select / Anchor Drag / Brush | Double-Click = Live Spectate |
//           Right / Right-Drag = Attack-Move / Focus / Formation Line-Drag | Alt+Right / V = Radial |
//           G = Instant Map <-> Live Spectate | Q/E/Tab = Cycle | F = Rally | R = Retreat | Space = Hotspot

(function () {
  const FOG_GRID = 120;
  const TERRAIN_RES = 2048;
  const TIER1_MAX_ZOOM = 1.25;
  const MAX_TACTICAL_ZOOM = 3.6;
  const MIN_ZOOM = 0.45;
  const MAGNETIC_HIT_PX = 24;
  const NEARBY_PRIMARY_RAD = 135;
  const NEARBY_FALLBACK_RAD = 240;
  const MAX_RALLY_BOTS = 12;

  const FACTION_COLORS = ["#ef4444", "#3b82f6", "#f59e0b", "#a855f7", "#10b981"];
  const SQUAD_PALETTE = [
    "#0ac8b9", "#f59e0b", "#a855f7", "#3b82f6", "#10b981", "#ec4899", "#fb923c", "#22d3ee",
  ];
  const PING_META = {
    attack: { label: "TẤN CÔNG", color: "#ef4444" },
    danger: { label: "NGUY HIỂM", color: "#f59e0b" },
    rally: { label: "TẬP KẾT", color: "#4ef2e4" },
    scout: { label: "SOI TẦM NHÌN", color: "#fae39c" },
  };
  const STANCE_COLORS = {
    attack_move: "#fae39c",
    force_march: "#4ef2e4",
    hold: "#c084fc",
    free: "#94a3b8",
  };
  const STANCE_LABELS = {
    attack_move: "TẤN CÔNG - DI CHUYỂN",
    force_march: "HÀNH QUÂN GẤP",
    hold: "CỐ THỦ CHỐT",
    free: "AI TỰ DO",
  };
  const SPACING_UNITS = {
    tight: 4.2,
    normal: 7.2,
    wide: 11.2,
  };

  function escapeHtml(s) {
    return String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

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

  function baseBotLabel(unit) {
    return String(unit?.botLabel || unit?.name || "Bot").replace(/_\d+$/, "").trim() || "Bot";
  }

  function weaponProfile(w) {
    const s = String(w || "").toLowerCase();
    if (!s || s === "fists" || s === "none") return { kind: "fists", len: 0, width: 0, color: "#94a3b8", short: "Tay không" };
    if (s.includes("mosin") || s.includes("sv98") || s.includes("awc") || s.includes("blr") || s.includes("mk12") || s.includes("m39") || s.includes("svd") || s.includes("garand") || s.includes("scout") || s.includes("l86")) {
      return { kind: "sniper", len: 13.5, width: 2.3, color: "#e2e8f0", short: s };
    }
    if (s.includes("m870") || s.includes("mp220") || s.includes("saiga") || s.includes("spas") || s.includes("usas") || s.includes("m1100")) {
      return { kind: "shotgun", len: 9.0, width: 3.4, color: "#fbbf24", short: s };
    }
    if (s.includes("m9") || s.includes("ot38") || s.includes("deagle") || s.includes("glock") || s.includes("p30l") || s.includes("flare")) {
      return { kind: "pistol", len: 6.2, width: 2.0, color: "#cbd5e1", short: s };
    }
    if (s.includes("mp5") || s.includes("mac10") || s.includes("ump") || s.includes("vector") || s.includes("scorpion")) {
      return { kind: "smg", len: 7.5, width: 2.4, color: "#38bdf8", short: s };
    }
    return { kind: "rifle", len: 10.2, width: 2.6, color: "#f8fafc", short: s };
  }

  function clampLineCount(n) {
    return Math.max(1, n | 0);
  }

  class CommanderMapController {
    constructor() {
      this.active = false;
      this.canvas = null;
      this.ctx = null;
      this.minimap = null;
      this.mctx = null;
      this.liveFrame = null;
      this.terrainCanvas = null;
      this.fogCanvas = null;
      this.fogCtx = null;

      this.view = null;
      this.room = null;
      this.myId = "";
      this.botsPalette = {};
      this.callbacks = {};
      this.lastGameId = "";
      this.lastPhase = "";
      this.orderSeq = 1;

      this.mapW = 960;
      this.mapH = 960;

      // Camera & 3-tier zoom state
      this.cam = { x: 480, y: 480, zoom: 0.88, minZoom: MIN_ZOOM, maxZoom: MAX_TACTICAL_ZOOM };
      this._savedOverviewCam = { x: 480, y: 480, zoom: 0.88 };
      this.viewMode = "map"; // "map" | "spectate"
      this.liveCam = null; // { camX, camY, z, screenW, screenH, activePlayerId, spectating, lastTs }
      this.liveConnectedGameId = "";
      this.liveConnecting = false;
      this.liveFallbackFollowId = 0; // graceful fallback when client/dist isn't available
      this.spectateTargetId = 0;
      this.detentCount = 0;
      this.detentLastTs = 0;
      this.detentBot = null;

      // 60fps smooth interpolation caches
      this._unitSmooth = new Map(); // id -> { x, y, dx, dy }
      this._enemySmooth = new Map(); // id -> { x, y, dx, dy }
      this._prevAllyHp = new Map(); // id -> hp
      this.hotspots = []; // { x, y, bornAt, ttl }

      // Auto-Squads (grouped by base bot label)
      this.squads = []; // [{ key, label, color, groupNum, unitIds, units, alive, avgHp, inCombat, marching, holding, centroid, leadId }]
      this._squadColors = new Map();
      this._autoGroupsAssigned = false;
      this._lastDockSig = "";

      // Selection, Control Groups, Tool Modes
      this.selectedUnitIds = new Set();
      this.controlGroups = { 1: [], 2: [], 3: [], 4: [], 5: [] };
      this.lastGroupTap = { num: 0, ts: 0 };
      this.lastClickTarget = { kind: "", id: "", ts: 0 };
      this.activeStance = "attack_move";
      this.deploySpacing = "normal";
      this.brushMode = false;

      // Hover & interactive screen caches (for crisp click hit-testing)
      this.pointerScreen = { x: 0, y: 0 };
      this.hoverBot = null;
      this._renderedBanners = []; // [{ sx, sy, w, h, squad, unitIds, leadId }]
      this._renderedAnchors = []; // [{ sx, sy, squad, unitIds, cx, cy }]

      // Pointer drag modes
      this.dragMode = null; // null | "box" | "pan" | "minimap" | "formation" | "anchor" | "brush"
      this.dragStart = { x: 0, y: 0 };
      this.dragCur = { x: 0, y: 0 };
      this.dragWorldStart = { x: 0, y: 0 };
      this.dragWorldCur = { x: 0, y: 0 };
      this.panCamStart = { x: 0, y: 0 };
      this.anchorDragSquad = null; // { unitIds, startPosMap, origCx, origCy }
      this.brushPoints = []; // [{ x, y }]
      this.keysDown = new Set();
      this._heldForwardedKeys = new Set();
      this.spaceHeld = false;

      // Radial Wheel
      this.radial = { open: false, mode: "order", screenX: 0, screenY: 0, worldX: 0, worldY: 0, hoverDir: null };

      // FX Ripples & Pings
      this.ripples = [];
      this.pings = [];
      this.rallyBeams = [];
      this.viewOnly = false;
      this.isWarGeneralMode = false;
      this.generalToken = null;
      this.generalWsUrl = "";
      this.embedBaseUrl = "";
      this.commanderName = "";
      this.keybinds = null;
      this._autoEnteredPlayForGame = "";

      this._rafId = 0;
      this._lastFrameTs = 0;
      this._bound = false;
      this._myReady = false;
      this._didAutoFocus = false;
      this._lastFilterSig = "";
      this._lastHudTs = 0;
      this._lastFogRenderTs = 0;
      this._lastMinimapTs = 0;
      this._lastFactionsHudSig = "";
      this._exploredMaskCanvas = null;
      this._exploredMaskCtx = null;
      this._visionStampCanvas = null;
      this._minimapTerrainCanvas = null;
    }

    init(callbacks = {}) {
      this.callbacks = callbacks;
      this.canvas = document.getElementById("cmd-canvas");
      this.ctx = this.canvas ? this.canvas.getContext("2d") : null;
      this.minimap = document.getElementById("cmd-minimap");
      this.mctx = this.minimap ? this.minimap.getContext("2d") : null;
      this.liveFrame = document.getElementById("cmd-live-frame");

      if (!this.terrainCanvas) {
        this.terrainCanvas = document.createElement("canvas");
        this.terrainCanvas.width = TERRAIN_RES;
        this.terrainCanvas.height = TERRAIN_RES;
      }
      if (!this._minimapTerrainCanvas) {
        this._minimapTerrainCanvas = document.createElement("canvas");
        this._minimapTerrainCanvas.width = 188;
        this._minimapTerrainCanvas.height = 188;
      }
      if (!this.fogCanvas) {
        this.fogCanvas = document.createElement("canvas");
        this.fogCanvas.width = 320;
        this.fogCanvas.height = 320;
        this.fogCtx = this.fogCanvas.getContext("2d");
      }
      if (!this._exploredMaskCanvas) {
        this._exploredMaskCanvas = document.createElement("canvas");
        this._exploredMaskCanvas.width = 320;
        this._exploredMaskCanvas.height = 320;
        this._exploredMaskCtx = this._exploredMaskCanvas.getContext("2d");
      }
      if (!this._visionStampCanvas) {
        const s = 128;
        this._visionStampCanvas = document.createElement("canvas");
        this._visionStampCanvas.width = s;
        this._visionStampCanvas.height = s;
        const sc = this._visionStampCanvas.getContext("2d");
        const grad = sc.createRadialGradient(s * 0.5, s * 0.5, s * 0.39, s * 0.5, s * 0.5, s * 0.5);
        grad.addColorStop(0, "rgba(255,255,255,1)");
        grad.addColorStop(1, "rgba(255,255,255,0)");
        sc.fillStyle = grad;
        sc.fillRect(0, 0, s, s);
      }

      if (!this._bound) {
        this._bound = true;
        this._bindEvents();
      }
    }

    openMatch({ room, myId, gameId, botsPalette = {}, viewOnly = false, generalToken = null, wsUrl = "", embedBaseUrl = "", commanderName = "", keybinds = null }) {
      this.room = room;
      this.myId = myId;
      this.botsPalette = botsPalette || {};
      this.viewOnly = Boolean(viewOnly);
      this.isWarGeneralMode = Boolean(room?.battleMode === "war_general");
      this.generalToken = generalToken || null;
      this.generalWsUrl = wsUrl || "";
      this.embedBaseUrl = (embedBaseUrl || "").replace(/\/+$/, "");
      this.commanderName = commanderName || "";
      this.keybinds = keybinds || null;
      this._autoEnteredPlayForGame = "";
      this.active = true;
      this._myReady = false;
      this._didAutoFocus = false;
      this._lastFilterSig = "";
      this._lastDockSig = "";
      this._autoGroupsAssigned = false;
      this._squadColors.clear();
      this.selectedUnitIds.clear();
      this.controlGroups = { 1: [], 2: [], 3: [], 4: [], 5: [] };
      this._unitSmooth.clear();
      this._enemySmooth.clear();
      this._prevAllyHp.clear();
      this.hotspots = [];
      this.ripples = [];
      this.pings = [];
      this.rallyBeams = [];
      this.brushMode = false;
      this.activeStance = "attack_move";
      this._sentCombatGameId = "";
      this.viewMode = "map";
      this.liveFallbackFollowId = 0;
      this.detentCount = 0;
      this.detentBot = null;
      this._heldForwardedKeys.clear();
      this.closeRadial();
      this._hideLiveFrame();
      this._syncBrushUI();
      this._syncStanceUI();
      this._syncCancelOrdersKeyHint();
      document.getElementById("screen-commander-battle")?.classList.remove("match-ending-fade");
      document.getElementById("cmd-detent-hint")?.classList.add("hidden");
      document.getElementById("cmd-victory-modal")?.classList.add("hidden");

      if (gameId && gameId !== this.lastGameId) {
        this.lastGameId = gameId;
        this.lastPhase = "deployment";
        this._exploredMaskCtx?.clearRect(0, 0, 320, 320);
        this._lastFogRenderTs = 0;
        this._lastMinimapTs = 0;
        this._lastFactionsHudSig = "";
        this.view = null;
        this.cam.x = 480;
        this.cam.y = 480;
        this.cam.zoom = 0.86;
        this._savedOverviewCam = { x: 480, y: 480, zoom: 0.86 };
        this.liveCam = null;
        this.liveConnectedGameId = "";
        this.liveConnecting = false;
        if (this.liveFrame) this.liveFrame.src = "about:blank";
        this._paintPlaceholderTerrain();
      }

      this._resize();
      this._updateControlGroupButtons();
      this._updateTierBadge();
      this._startLoop();

      // Pre-connect War General playable iframe so combat transition is instant (<16ms)
      // and keep it un-hidden (z-index: 0, opacity: 0) so WebGL/WS never pause!
      if (this.isWarGeneralMode && this.generalToken && this.generalWsUrl && this.embedBaseUrl && this.liveFrame) {
        const params = new URLSearchParams({
          embed: "war_general",
          u: btoa(this.generalWsUrl),
          jt: this.generalToken,
          name: this.commanderName || "Chỉ huy",
        });
        this.liveConnectedGameId = gameId || this.lastGameId;
        this.liveFrame.classList.remove("hidden", "live-visible");
        this.liveFrame.src = `${this.embedBaseUrl}/?${params.toString()}`;
      }
    }

    _getMoveKeyCodes() {
      const kb = this.keybinds || {};
      const getCode = (name, def) => (kb[name] && kb[name].type === 1 && Number(kb[name].code) > 0 ? Number(kb[name].code) : def);
      return new Set([
        getCode("MoveUp", 87),
        getCode("MoveDown", 83),
        getCode("MoveLeft", 65),
        getCode("MoveRight", 68),
      ]);
    }

    _getTacticalMapKeyCode() {
      const kb = this.keybinds || {};
      if (kb.TacticalMap === null) return 0;
      return kb.TacticalMap && kb.TacticalMap.type === 1 && Number(kb.TacticalMap.code) > 0
        ? Number(kb.TacticalMap.code)
        : 71;
    }

    _getCancelOrdersBind() {
      const kb = this.keybinds || {};
      if (kb.CancelOrders === null) return null;
      if (kb.CancelOrders && kb.CancelOrders.type > 0) {
        return { type: Number(kb.CancelOrders.type), code: Number(kb.CancelOrders.code) };
      }
      return { type: 1, code: 90 }; // Z (keeps Survev native X = Cancel Heal untouched!)
    }

    _getCancelOrdersKeyCode() {
      const b = this._getCancelOrdersBind();
      return b && b.type === 1 && b.code > 0 ? b.code : 0;
    }

    _formatKeyLabel(code) {
      const c = Number(code);
      if (c >= 65 && c <= 90) return String.fromCharCode(c);
      if (c >= 48 && c <= 57) return String.fromCharCode(c);
      const sp = { 32: "Space", 9: "Tab", 13: "Enter" };
      return sp[c] || `Key${c}`;
    }

    _formatBindLabel(bind) {
      if (!bind || !bind.type) return "—";
      if (bind.type === 2) {
        return bind.code === 0 ? "Chuột Trái" : bind.code === 2 ? "Chuột Phải" : bind.code === 1 ? "Chuột Giữa" : `M${bind.code}`;
      }
      if (bind.type === 3) return bind.code > 0 ? "Cuộn ↓" : "Cuộn ↑";
      return this._formatKeyLabel(bind.code);
    }

    _syncCancelOrdersKeyHint() {
      const lbl = this._formatBindLabel(this._getCancelOrdersBind());
      const freeBtn = document.getElementById("btn-cmd-free-stance");
      if (freeBtn) {
        freeBtn.textContent = lbl === "—" ? "Tự Do" : `[${lbl}] Tự Do`;
        freeBtn.title = lbl === "—" ? "Dừng lệnh chỉ thị cho tất cả bot" : `Dừng lệnh chỉ thị cho tất cả bot (${lbl})`;
      }
      this._syncObserverModeUI();
    }

    cancelAllMyOrders() {
      if (!this.active || this.viewOnly || !this.view) return;
      if (this.view.phase === "deployment") return;
      const now = performance.now();
      if (this._lastCancelAllTs && now - this._lastCancelAllTs < 150) return;
      this._lastCancelAllTs = now;
      const myAllies = this._getMyAllies();
      const ordered = myAllies.filter((a) => a.order && a.order.stance !== "free");
      const baseOrderId = this.orderSeq++;
      const allUnitIds = myAllies.map((a) => a.botUnitId);
      const unitOrders = allUnitIds.map((uid) => ({ botUnitId: uid, orderId: baseOrderId, stance: "free" }));
      // Clear local visual order lines immediately (0ms perceived latency)
      for (const a of myAllies) {
        a.order = null;
      }
      this.activeStance = "attack_move";
      this._syncStanceUI();
      this.callbacks.onIssueOrder?.({
        unitIds: "all",
        cancelAll: true,
        order: { orderId: baseOrderId, stance: "free" },
        unitOrders,
      });
      const anchor = this._getTacticalAnchorPos(this.cam.x, this.cam.y);
      this.ripples.push({
        x: anchor.x,
        y: anchor.y,
        color: "#c084fc",
        bornAt: performance.now(),
        ttl: 950,
        maxR: 38,
        label: ordered.length > 0 ? `🔓 DỪNG CHỈ THỊ (${ordered.length} BOT)` : "🔓 TẤT CẢ BOT: AI TỰ DO",
      });
      this.callbacks.onToast?.(
        ordered.length > 0
          ? `Đã dừng lệnh chỉ thị cho ${ordered.length} bot — toàn quân chuyển sang AI tự do.`
          : "Toàn bộ bot đã ở chế độ AI tự do.",
        "",
      );
      this._renderSquadDock();
    }

    applyKeybinds(keybinds) {
      this.keybinds = keybinds || null;
      this._syncCancelOrdersKeyHint();
      try {
        this.liveFrame?.contentWindow?.postMessage({ type: "cmd_apply_keybinds", keybinds: this.keybinds }, "*");
      } catch { /* ignore */ }
    }

    enterPlayMode() {
      if (!this.isWarGeneralMode || !this.active) return;
      this.viewMode = "play";
      this.keysDown.clear();
      const carryKeys = [...this._heldForwardedKeys];
      this._heldForwardedKeys.clear();
      this.closeRadial();
      const screen = document.getElementById("screen-commander-battle");
      if (screen) screen.classList.add("war-general-play");
      this.liveFrame?.classList.remove("hidden");
      this.liveFrame?.classList.add("live-visible");
      try {
        if (carryKeys.length > 0) {
          this.liveFrame?.contentWindow?.postMessage({ type: "cmd_preserve_move_keys", keys: carryKeys }, "*");
        }
        this.liveFrame?.contentWindow?.postMessage({ type: "cmd_set_visible", visible: true }, "*");
        this.liveFrame?.contentWindow?.postMessage({ type: "cmd_apply_keybinds", keybinds: this.keybinds }, "*");
        this.liveFrame?.contentWindow?.postMessage({ type: "cmd_focus_game" }, "*");
        this.liveFrame?.focus();
      } catch { /* ignore */ }
      this._updateTierBadge();
    }

    exitPlayModeToMap(opts = {}) {
      if (this.viewMode !== "play") return;
      this.viewMode = "map";
      this.closeRadial();
      const carryKeys = Array.isArray(opts?.carryKeys)
        ? opts.carryKeys.map(Number).filter((n) => Number.isFinite(n) && n > 0)
        : [];
      for (const kc of carryKeys) {
        this._heldForwardedKeys.add(kc);
      }
      const screen = document.getElementById("screen-commander-battle");
      if (screen) screen.classList.remove("war-general-play");
      // Keep #cmd-live-frame ALIVE underneath (z-index: 0, opacity: 0, NOT display:none)
      // so forwarded WASD keys keep walking the War General seamlessly while Tactical Map is open!
      this.liveFrame?.classList.remove("live-visible");
      this.liveFrame?.classList.remove("hidden");
      try {
        if (carryKeys.length > 0) {
          this.liveFrame?.contentWindow?.postMessage({ type: "cmd_preserve_move_keys", keys: carryKeys }, "*");
        }
        this.liveFrame?.contentWindow?.postMessage({ type: "cmd_set_visible", visible: false }, "*");
      } catch { /* ignore */ }
      try { window.focus(); } catch { /* ignore */ }
      if (opts && opts.centerOnPos) {
        this.cam.x = opts.centerOnPos.x;
        this.cam.y = opts.centerOnPos.y;
        this.cam.zoom = Math.max(1.35, this.cam.zoom);
        this._clampCam();
      } else {
        const myGen = (this.view?.allies || []).find((a) => a.isWarGeneral && a.commanderId === this.myId);
        if (myGen) {
          this.cam.x = myGen.pos.x;
          this.cam.y = myGen.pos.y;
          this.cam.zoom = Math.max(1.35, this.cam.zoom);
          this._clampCam();
        }
      }
      this._updateTierBadge();
    }

    toggleTacticalMap(opts = {}) {
      if (this.isWarGeneralMode) {
        if (this.viewMode === "play") this.exitPlayModeToMap(opts);
        else this.enterPlayMode();
      } else {
        this.toggleSpectateMode();
      }
    }

    beginMatchFadeOut() {
      this._heldForwardedKeys.clear();
      this.keysDown.clear();
      this.spaceHeld = false;
      this.dragMode = null;
      this.closeRadial();
      try {
        this.liveFrame?.contentWindow?.postMessage({ type: "cmd_clear_keys" }, "*");
        this.liveFrame?.blur?.();
        window.focus();
      } catch { /* ignore */ }
      const screen = document.getElementById("screen-commander-battle");
      if (screen) screen.classList.add("match-ending-fade");
      document.getElementById("cmd-detent-hint")?.classList.add("hidden");
      document.getElementById("cmd-resign-modal")?.classList.add("hidden");
      document.getElementById("cmd-victory-modal")?.classList.add("hidden");
    }

    close() {
      this.active = false;
      this.isWarGeneralMode = false;
      this._heldForwardedKeys.clear();
      const screen = document.getElementById("screen-commander-battle");
      if (screen) screen.classList.remove("war-general-play", "match-ending-fade");
      this.closeRadial();
      this._hideLiveFrame();
      if (this.liveFrame) {
        try { this.liveFrame.src = "about:blank"; } catch { /* ignore */ }
      }
      this.liveConnectedGameId = "";
      this.liveConnecting = false;
      this.liveCam = null;
      if (this._rafId) {
        cancelAnimationFrame(this._rafId);
        this._rafId = 0;
      }
    }

    _hideLiveFrame() {
      this.liveFrame?.classList.remove("live-visible");
      this.liveFrame?.classList.add("hidden");
      try { this.liveFrame?.contentWindow?.postMessage({ type: "cmd_set_visible", visible: false }, "*"); } catch { /* ignore */ }
      document.getElementById("cmd-spectate-bar")?.classList.add("hidden");
      if (this.canvas) this.canvas.style.background = "";
    }

    _showLiveFrame() {
      this.liveFrame?.classList.remove("hidden");
      try { this.liveFrame?.contentWindow?.postMessage({ type: "cmd_set_visible", visible: true }, "*"); } catch { /* ignore */ }
      // Force transition paint
      requestAnimationFrame(() => {
        if (this.viewMode === "spectate") {
          this.liveFrame?.classList.add("live-visible");
        }
      });
      document.getElementById("cmd-spectate-bar")?.classList.remove("hidden");
      document.getElementById("cmd-detent-hint")?.classList.add("hidden");
    }

    _syncObserverModeUI() {
      const screen = document.getElementById("screen-commander-battle");
      const obsBar = document.getElementById("cmd-observer-bar");
      const hint = document.getElementById("cmd-hint-text");
      if (screen) screen.classList.toggle("observer-mode", this.viewOnly);
      if (obsBar) obsBar.classList.toggle("hidden", !this.viewOnly);
      if (hint) {
        const zLbl = this._formatBindLabel(this._getCancelOrdersBind());
        const gCode = this._getTacticalMapKeyCode();
        const gLbl = gCode ? this._formatKeyLabel(gCode) : "—";
        hint.textContent = this.viewOnly
          ? `Chế độ Quan Sát · Kéo trái: Di chuyển bản đồ · Đúp chuột bot: Xem cận cảnh · ${gLbl}: Bản đồ`
          : this.isWarGeneralMode
            ? `WASD: Di chuyển Tướng · Trái: Chọn / Đưa quân · Giữ Phải: Menu lệnh · ${zLbl}: Dừng lệnh toàn quân · ${gLbl}: Vào bắn`
            : `Trái: Chọn / Đưa quân · Giữ Phải: Menu lệnh · Shift+Kéo Phải: Vẽ đội hình · ${zLbl}: Dừng lệnh toàn quân · ${gLbl}: Bản đồ`;
      }
    }

    _getFactionColor(teamId) {
      const f = this.room?.factions?.find((x) => x.id === teamId);
      return f?.color || FACTION_COLORS[((Number(teamId) || 1) - 1) % FACTION_COLORS.length] || "#3b82f6";
    }

    _getFactionName(teamId) {
      const f = this.room?.factions?.find((x) => x.id === teamId);
      return f?.name || `Phe ${teamId || 1}`;
    }

    /* ============================================================
       EMBEDDED LIVE SURVEV SPECTATE BRIDGE (TIER 3)
       ============================================================ */
    async enterSpectate(playerId = 0) {
      // War General players fight on the battlefield directly and cannot spectate bot POVs
      if (this.isWarGeneralMode) return;
      if (!this.active || !this.view) return;
      const pool = this.viewOnly ? (this.view.allies || []) : this._getMyAllies();
      let target = playerId > 0
        ? ((this.view.allies || []).find((a) => a.id === playerId) || pool.find((a) => a.id === playerId))
        : (this._getSelectedAllies()[0] || pool[0]);
      if (!target) {
        target = (this.view.allies || [])[0];
      }
      if (!target) return;

      // Clear single-unit selection when entering Live Spectate so direct clicks rally nearby bots immediately
      if (!this.viewOnly && this.selectedUnitIds.size === 1) {
        this.selectedUnitIds.clear();
        this._updateHud();
        this._renderSquadDock();
      }

      if (this.viewMode === "map") {
        this._savedOverviewCam = { x: this.cam.x, y: this.cam.y, zoom: this.cam.zoom };
      }
      this.spectateTargetId = target.id;
      this.viewMode = "spectate";
      this.detentCount = 0;
      this.detentBot = null;
      this._updateTierBadge();
      this._updateSpectateBar();
      document.getElementById("cmd-spectate-bar")?.classList.remove("hidden");
      document.getElementById("cmd-detent-hint")?.classList.add("hidden");

      const gameId = this.view.gameId || this.lastGameId;

      // Instant switch (<16ms) if iframe already connected to this game!
      if (this.liveConnectedGameId === gameId && this.liveFrame?.contentWindow) {
        this.liveFallbackFollowId = 0;
        this._showLiveFrame();
        this.liveFrame.contentWindow.postMessage({ type: "cmd_select_player", playerId: target.id }, "*");
        this.liveFrame.contentWindow.postMessage({ type: "cmd_ping_bridge" }, "*");
        if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
        return;
      }

      if (this.liveConnecting) return;
      this.liveConnecting = true;

      try {
        const res = await this.callbacks.onRequestSpectate?.(target.id);
        if (!this.active || this.viewMode !== "spectate") {
          this.liveConnecting = false;
          return;
        }
        if (!res?.ok || !res.joinToken || !res.wsUrl) {
          this.liveConnecting = false;
          this.liveFallbackFollowId = target.id;
          this.callbacks.onToast?.("Chưa kết nối được Web Spectate — dùng Camera HD cận chiến.", "");
          return;
        }
        const params = new URLSearchParams({
          embed: "commander",
          u: btoa(res.wsUrl),
          jt: res.joinToken,
        });
        const src = `${res.embedBaseUrl}/?${params.toString()}`;
        this.liveConnectedGameId = gameId;
        this.liveCam = null;
        this.liveFallbackFollowId = target.id;
        if (this.liveFrame) {
          this.liveFrame.classList.remove("hidden");
          this.liveFrame.src = src;
        }
        if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
      } catch {
        this.liveFallbackFollowId = target.id;
      } finally {
        this.liveConnecting = false;
      }
    }

    exitSpectateToMap({ zoom = null, centerOnLiveCam = false } = {}) {
      if (this.viewMode !== "spectate") return;
      this.viewMode = "map";
      this._hideLiveFrame();
      this.liveFallbackFollowId = 0;
      if (centerOnLiveCam) {
        const focus = this._getSpectatedPos();
        if (focus) {
          this.cam.x = focus.x;
          this.cam.y = focus.y;
        }
        this.cam.zoom = zoom ?? 2.65;
      } else {
        this.cam.x = this._savedOverviewCam.x;
        this.cam.y = this._savedOverviewCam.y;
        this.cam.zoom = zoom ?? this._savedOverviewCam.zoom;
      }
      this._clampCam();
      this._updateTierBadge();
    }

    toggleSpectateMode() {
      if (!this.active) return;
      if (this.viewMode === "spectate") {
        this.exitSpectateToMap({ centerOnLiveCam: false });
      } else {
        const sel = this._getSelectedAllies()[0];
        const targetId = sel?.id || this.spectateTargetId || this._getMyAllies()[0]?.id || 0;
        void this.enterSpectate(targetId);
      }
    }

    stepSpectate(dir = 1) {
      const list = (!this.viewOnly && this._getMyAllies().length) ? this._getMyAllies() : (this.view?.allies || []);
      if (!list.length) return;
      const curId = this.liveCam?.activePlayerId || this.spectateTargetId;
      let idx = list.findIndex((a) => a.id === curId);
      idx = idx < 0 ? 0 : (idx + dir + list.length) % list.length;
      const next = list[idx];
      this.spectateTargetId = next.id;
      this.liveFallbackFollowId = next.id;
      if (this.liveFrame?.contentWindow && this.liveConnectedGameId === (this.view?.gameId || this.lastGameId)) {
        this.liveFrame.contentWindow.postMessage({ type: "cmd_select_player", playerId: next.id }, "*");
      }
      this._updateSpectateBar();
      if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
    }

    spectateKillLeader() {
      const list = this.view?.allies || [];
      if (!list.length) return;
      const best = [...list].sort((a, b) => (b.kills || 0) - (a.kills || 0) || (b.health || 0) - (a.health || 0))[0];
      if (best) void this.enterSpectate(best.id);
    }

    _getSpectatedPos() {
      if (this.liveCam && performance.now() - this.liveCam.lastTs < 2000) {
        return { x: this.liveCam.camX, y: this.liveCam.camY };
      }
      const tid = this.liveCam?.activePlayerId || this.spectateTargetId || this.liveFallbackFollowId;
      const unit = (this.view?.allies || []).find((a) => a.id === tid);
      if (unit) return this._getSmoothUnitPos(unit);
      return null;
    }

    _updateTierBadge() {
      const badge = document.getElementById("cmd-tier-badge");
      const btn = document.getElementById("btn-cmd-spectate");
      if (this.viewMode === "play") {
        if (badge) { badge.textContent = "WAR GENERAL · TRỰC TIẾP"; badge.className = "cmd-tier-badge t3"; }
        if (btn) btn.textContent = "[G] Bản Đồ Chiến Thuật";
      } else if (this.viewMode === "spectate") {
        if (badge) { badge.textContent = "CẬN CẢNH TRỰC TIẾP"; badge.className = "cmd-tier-badge t3"; }
        if (btn) btn.textContent = "[G] Bản Đồ Lớn";
      } else if (this.isWarGeneralMode) {
        if (badge) { badge.textContent = "BẢN ĐỒ CHIẾN THUẬT"; badge.className = "cmd-tier-badge t2"; }
        if (btn) btn.textContent = "[G] Vào Bắn (Tướng)";
      } else if (this.cam.zoom < TIER1_MAX_ZOOM) {
        if (badge) { badge.textContent = "VỆ TINH"; badge.className = "cmd-tier-badge"; }
        if (btn) btn.textContent = "[G] Cận Cảnh";
      } else {
        if (badge) { badge.textContent = "CHIẾN THUẬT HD"; badge.className = "cmd-tier-badge t2"; }
        if (btn) btn.textContent = "[G] Cận Cảnh";
      }
    }

    _updateSpectateBar() {
      const bar = document.getElementById("cmd-spectate-bar");
      if (!bar || this.viewMode !== "spectate") return;
      const tid = (this.liveCam && performance.now() - this.liveCam.lastTs < 2000 && this.liveCam.activePlayerId)
        ? this.liveCam.activePlayerId
        : this.spectateTargetId;
      const u = (this.view?.allies || []).find((a) => a.id === tid);
      const nameEl = document.getElementById("cmd-spec-bot-name");
      const metaEl = document.getElementById("cmd-spec-bot-meta");
      if (u) {
        if (nameEl) nameEl.textContent = u.botLabel || u.name || `Bot #${u.id}`;
        const wp = weaponProfile(u.weapon).short;
        const sc = scopeShortLabel(u.scope);
        if (metaEl) metaEl.textContent = `HP ${Math.round(u.health)} · ${wp}${sc ? ` · ${sc}` : ""} · ${u.kills || 0} Kills`;
      } else if (nameEl) {
        nameEl.textContent = "Đang kết nối góc nhìn...";
      }
    }

    /* ============================================================
       SERVER SNAPSHOT & AUTO-SQUADS
       ============================================================ */
    onCommanderView(view) {
      if (!view) return;
      const isNewGame = view.gameId && view.gameId !== this.lastGameId;
      if (isNewGame) {
        this.lastGameId = view.gameId;
        this._exploredMaskCtx?.clearRect(0, 0, 320, 320);
        this._lastFogRenderTs = 0;
        this.lastPhase = view.phase || "deployment";
        this._autoGroupsAssigned = false;
      }

      this.view = view;
      const nextW = view.mapWidth || 960;
      const nextH = view.mapHeight || 960;
      const sizeChanged = nextW !== this.mapW || nextH !== this.mapH;
      this.mapW = nextW;
      this.mapH = nextH;
      if (isNewGame || sizeChanged) {
        this.cam.x = this.mapW * 0.5;
        this.cam.y = this.mapH * 0.5;
        this._savedOverviewCam = { x: this.cam.x, y: this.cam.y, zoom: this.cam.zoom };
      }
      if (view.observerOnly && !this.viewOnly) {
        this.viewOnly = true;
        this._syncObserverModeUI();
      }

      if (view.mapLayout) {
        this._renderTerrainCache(view.mapLayout);
      }

      if (view.phase && view.phase !== this.lastPhase) {
        const prev = this.lastPhase;
        this.lastPhase = view.phase;
        if (view.phase === "combat") {
          this.brushMode = false;
          this._syncBrushUI();
        }
        if (this.callbacks.onPhaseChange) this.callbacks.onPhaseChange(view.phase, prev);
      }
      const curGid = view.gameId || this.lastGameId;
      if (view.phase === "combat" && curGid && this._sentCombatGameId !== curGid) {
        this._sentCombatGameId = curGid;
        if (this.callbacks.onPhaseChange) this.callbacks.onPhaseChange("combat", "deployment");
      }
      // Auto-drop player into playable War General view the instant combat starts!
      if (this.isWarGeneralMode && view.phase === "combat" && curGid && this._autoEnteredPlayForGame !== curGid) {
        this._autoEnteredPlayForGame = curGid;
        if (this.generalToken && this.viewMode !== "play") {
          this.enterPlayMode();
        }
      }

      // Stamp smooth explored Fog-of-War mask (10 Hz, zero blocky grid!) & prune dead IDs
      const allies = view.allies || [];
      const now = performance.now();
      const maskCtx = this._exploredMaskCtx;
      const mw = this._exploredMaskCanvas ? this._exploredMaskCanvas.width : 320;
      const mh = this._exploredMaskCanvas ? this._exploredMaskCanvas.height : 320;
      const msx = mw / this.mapW;
      const msy = mh / this.mapH;
      const liveAllyNumericIds = new Set();

      for (let i = 0; i < allies.length; i++) {
        const a = allies[i];
        if (!a || (a.health <= 0 && !a.downed)) continue;
        liveAllyNumericIds.add(a.id);

        const prevHp = this._prevAllyHp.get(a.id);
        if ((prevHp !== undefined && a.health < prevHp - 1) || a.recentlyFired) {
          this._recordHotspot(a.pos.x, a.pos.y, now);
        }
        this._prevAllyHp.set(a.id, a.health);

        if (!this._unitSmooth.has(a.id)) {
          this._unitSmooth.set(a.id, { x: a.pos.x, y: a.pos.y, dx: a.dir?.x ?? 1, dy: a.dir?.y ?? 0 });
        }

        if (maskCtx && this._visionStampCanvas) {
          const radPx = (a.visionRad || 38) * msx;
          const cx = a.pos.x * msx;
          const cy = mh - a.pos.y * msy;
          maskCtx.drawImage(this._visionStampCanvas, cx - radPx, cy - radPx, radPx * 2, radPx * 2);
        }
      }

      const liveEnemyNumericIds = new Set();
      for (const e of view.visibleEnemies || []) {
        liveEnemyNumericIds.add(e.id);
        if (!this._enemySmooth.has(e.id)) {
          this._enemySmooth.set(e.id, { x: e.pos.x, y: e.pos.y, dx: e.dir?.x ?? 1, dy: e.dir?.y ?? 0 });
        }
        if (e.recentlyFired) this._recordHotspot(e.pos.x, e.pos.y, now);
      }

      // Prune dead units from smooth caches to keep memory bounded
      for (const id of this._unitSmooth.keys()) {
        if (!liveAllyNumericIds.has(id)) {
          this._unitSmooth.delete(id);
          this._prevAllyHp.delete(id);
        }
      }
      for (const id of this._enemySmooth.keys()) {
        if (!liveEnemyNumericIds.has(id)) this._enemySmooth.delete(id);
      }

      // Prune dead units from selection
      const aliveIds = new Set(this._getMyAllies().map((a) => a.botUnitId));
      for (const uid of [...this.selectedUnitIds]) {
        if (!aliveIds.has(uid)) this.selectedUnitIds.delete(uid);
      }

      this._rebuildBotSquads();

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
        this.cam.zoom = 1.08;
        this._savedOverviewCam = { x: this.cam.x, y: this.cam.y, zoom: this.cam.zoom };
      }

      if (now - this._lastHudTs >= 120) {
        this._lastHudTs = now;
        this._updateHud();
        this._updateSpectateBar();
      }
    }

    _recordHotspot(x, y, now) {
      for (const h of this.hotspots) {
        if (Math.hypot(h.x - x, h.y - y) < 42) {
          h.x = x; h.y = y; h.bornAt = now;
          return;
        }
      }
      this.hotspots.push({ x, y, bornAt: now, ttl: 6500 });
      if (this.hotspots.length > 8) this.hotspots.shift();
    }

    _getMyAllies() {
      return (this.view?.allies || []).filter((a) => !a.isWarGeneral && a.commanderId === this.myId && a.botUnitId);
    }

    _getSelectedAllies() {
      return this._getMyAllies().filter((a) => this.selectedUnitIds.has(a.botUnitId));
    }

    _getSmoothUnitPos(unit) {
      const s = this._unitSmooth.get(unit.id);
      return s ? { x: s.x, y: s.y, dx: s.dx, dy: s.dy } : { x: unit.pos.x, y: unit.pos.y, dx: unit.dir?.x ?? 1, dy: unit.dir?.y ?? 0 };
    }

    _getSmoothEnemyPos(enemy) {
      const s = this._enemySmooth.get(enemy.id);
      return s ? { x: s.x, y: s.y, dx: s.dx, dy: s.dy } : { x: enemy.pos.x, y: enemy.pos.y, dx: enemy.dir?.x ?? 1, dy: enemy.dir?.y ?? 0 };
    }

    _getSquadColor(label) {
      if (!this._squadColors.has(label)) {
        const fromReg = this.botsPalette?.[label];
        if (fromReg) {
          this._squadColors.set(label, fromReg);
        } else {
          const idx = this._squadColors.size % SQUAD_PALETTE.length;
          this._squadColors.set(label, SQUAD_PALETTE[idx]);
        }
      }
      return this._squadColors.get(label);
    }

    _rebuildBotSquads() {
      if (this.viewOnly) {
        const byTeam = new Map();
        for (const a of this.view?.allies || []) {
          const tid = a.teamId || 1;
          if (!byTeam.has(tid)) byTeam.set(tid, []);
          byTeam.get(tid).push(a);
        }
        const tids = [...byTeam.keys()].sort((x, y) => x - y);
        this.squads = tids.map((tid) => {
          const units = byTeam.get(tid);
          const avgHp = units.reduce((s, u) => s + (u.health || 0), 0) / Math.max(1, units.length);
          const kills = units.reduce((s, u) => s + (u.kills || 0), 0);
          const inCombat = units.some((u) => u.recentlyFired);
          const cx = units.reduce((s, u) => s + u.pos.x, 0) / Math.max(1, units.length);
          const cy = units.reduce((s, u) => s + u.pos.y, 0) / Math.max(1, units.length);
          const best = [...units].sort((a, b) => (b.kills || 0) - (a.kills || 0))[0] || units[0];
          return {
            key: `team_${tid}`,
            teamId: tid,
            label: this._getFactionName(tid),
            color: this._getFactionColor(tid),
            groupNum: 0,
            units,
            unitIds: units.map((u) => u.botUnitId || String(u.id)),
            alive: units.length,
            kills,
            avgHp: Math.round(avgHp),
            inCombat,
            marching: false,
            holding: false,
            selected: false,
            centroid: { x: cx, y: cy },
            leadId: best?.id || 0,
          };
        });
        this._renderSquadDock();
        return;
      }

      const myAllies = this._getMyAllies();
      const map = new Map();
      for (const a of myAllies) {
        const key = baseBotLabel(a);
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(a);
      }

      const keys = [...map.keys()].sort();
      // Auto-populate control groups 1..5 by Bot Type ONCE at start of match
      if (!this._autoGroupsAssigned && keys.length > 0) {
        this._autoGroupsAssigned = true;
        for (let i = 0; i < Math.min(5, keys.length); i++) {
          this.controlGroups[i + 1] = map.get(keys[i]).map((u) => u.botUnitId);
        }
        this._updateControlGroupButtons();
      }

      this.squads = keys.map((key, idx) => {
        const units = map.get(key);
        const unitIds = units.map((u) => u.botUnitId);
        const color = this._getSquadColor(key);
        const avgHp = units.reduce((s, u) => s + (u.health || 0), 0) / Math.max(1, units.length);
        const inCombat = units.some((u) => u.recentlyFired);
        const holding = units.some((u) => u.order?.stance === "hold");
        const marching = units.some((u) => u.order && u.order.stance !== "hold" && u.order.stance !== "free");
        const cx = units.reduce((s, u) => s + u.pos.x, 0) / Math.max(1, units.length);
        const cy = units.reduce((s, u) => s + u.pos.y, 0) / Math.max(1, units.length);
        const selected = unitIds.some((id) => this.selectedUnitIds.has(id));
        return {
          key,
          label: key,
          color,
          groupNum: idx < 5 ? idx + 1 : 0,
          units,
          unitIds,
          alive: units.length,
          avgHp: Math.round(avgHp),
          inCombat,
          marching,
          holding,
          selected,
          centroid: { x: cx, y: cy },
          leadId: units[0]?.id || 0,
        };
      });

      this._renderSquadDock();
    }

    _renderSquadDock() {
      const dock = document.getElementById("cmd-squad-dock");
      if (!dock) return;
      const sig = `${this.isWarGeneralMode ? "wg" : "cmd"}|` + this.squads
        .map((sq) => `${sq.key}:${sq.alive}:${Math.round(sq.avgHp / 5)}:${sq.selected ? 1 : 0}:${sq.inCombat ? 1 : 0}:${sq.marching ? 1 : 0}:${sq.holding ? 1 : 0}`)
        .join("|");
      if (sig === this._lastDockSig) return;
      this._lastDockSig = sig;

      dock.innerHTML = this.squads.map((sq) => {
        const stCls = sq.inCombat ? "combat" : sq.holding ? "hold" : sq.marching ? "march" : "";
        const stTxt = this.viewOnly
          ? (sq.inCombat ? `🔥 ${sq.kills || 0} Kills` : `${sq.kills || 0} Kills`)
          : (sq.inCombat ? "🔥 Giao tranh" : sq.holding ? "🛡 Cố thủ" : sq.marching ? "➡ Hành quân" : "AI tự do");
        const eyeBtn = this.isWarGeneralMode
          ? ""
          : `<button type="button" class="cmd-sq-eye" data-sqeye="${sq.leadId}" title="Soi cận cảnh đội ${escapeHtml(sq.label)}">👁</button>`;
        return `<div class="cmd-squad-card${sq.selected ? " selected" : ""}" data-sqkey="${escapeHtml(sq.key)}" style="--sq-color:${escapeHtml(sq.color)}">
          <div class="cmd-sq-top">
            <div class="cmd-sq-title">
              ${sq.groupNum ? `<span class="cmd-sq-key">${sq.groupNum}</span>` : ""}
              <span class="cmd-sq-name">${escapeHtml(sq.label)}</span>
            </div>
            ${eyeBtn}
          </div>
          <div class="cmd-sq-meta">
            <span>${sq.alive} quân · ${sq.avgHp}% HP</span>
            <span class="cmd-sq-status ${stCls}">${stTxt}</span>
          </div>
          <div class="cmd-sq-hp-track"><div class="cmd-sq-hp-fill" style="width:${Math.max(4, sq.avgHp)}%"></div></div>
        </div>`;
      }).join("");

      dock.querySelectorAll(".cmd-squad-card").forEach((card) => {
        card.addEventListener("click", (e) => {
          const eye = e.target.closest("[data-sqeye]");
          if (eye) {
            e.stopPropagation();
            if (!this.isWarGeneralMode) void this.enterSpectate(Number(eye.dataset.sqeye));
            return;
          }
          const key = card.dataset.sqkey;
          const sq = this.squads.find((s) => s.key === key);
          if (!sq) return;
          const now = performance.now();
          if (!this.viewOnly) {
            if (!e.shiftKey) this.selectedUnitIds.clear();
            sq.unitIds.forEach((id) => this.selectedUnitIds.add(id));
          }
          if (!this.isWarGeneralMode && this.lastClickTarget.kind === "squad" && this.lastClickTarget.id === key && now - this.lastClickTarget.ts < 380) {
            void this.enterSpectate(sq.leadId);
          } else if (this.viewMode === "map") {
            this.cam.x = sq.centroid.x;
            this.cam.y = sq.centroid.y;
            this._clampCam();
          }
          this.lastClickTarget = { kind: "squad", id: key, ts: now };
          this._updateHud();
          this._renderSquadDock();
          if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
        });
      });
    }

    onPing(ping) {
      if (!ping) return;
      this.pings.push({ ...ping, bornAt: performance.now(), ttl: 3800 });
      if (this.callbacks.onPingSfx) this.callbacks.onPingSfx();
    }

    showVictory(room, winningTeamId, factionStats, meta = {}) {
      const myFactionId = meta.myFactionId ?? this.view?.factionId ?? 0;
      const isWin = Boolean(myFactionId && winningTeamId && myFactionId === winningTeamId);
      const isLoss = Boolean(myFactionId && winningTeamId && myFactionId !== winningTeamId);
      const winner = room?.factions?.find((f) => f.id === winningTeamId);
      const card = document.getElementById("cmd-victory-card");
      const titleEl = document.getElementById("cmd-victory-title");
      const nameEl = document.getElementById("cmd-victory-faction-name");
      const subEl = document.getElementById("cmd-victory-subtitle");
      const crestEl = document.getElementById("cmd-victory-crest-img");
      const embersEl = document.getElementById("cmd-victory-embers");

      if (card) {
        card.classList.remove("outcome-victory", "outcome-defeat");
        void card.offsetWidth;
        card.classList.add(isLoss ? "outcome-defeat" : "outcome-victory");
      }
      if (titleEl) {
        titleEl.textContent = isLoss ? "THẤT BẠI" : (isWin ? "CHIẾN THẮNG" : "KẾT THÚC");
      }
      if (crestEl) {
        crestEl.src = isLoss ? "assets/img/crossed-swords.svg" : "assets/img/crown.svg";
      }
      if (nameEl) {
        nameEl.textContent = winner ? `${winner.name}` : "TRẬN ĐẤU KẾT THÚC";
        nameEl.style.color = winner ? winner.color : "#fae39c";
      }
      if (subEl) {
        if (meta.endReason === "general_fallen") {
          subEl.textContent = isWin
            ? "ĐÃ TRẢM CHỦ TƯỚNG ĐỐI PHƯƠNG!"
            : "CHỦ TƯỚNG CỦA BẠN ĐÃ TỬ TRẬN!";
        } else if (meta.endReason === "surrender") {
          subEl.textContent = isWin ? "Đối phương đã đầu hàng!" : "Phe bạn đã rút lui đầu hàng.";
        } else {
          subEl.textContent = isWin ? "Đại quân thống lĩnh toàn bộ chiến trường!" : "Toàn bộ phòng tuyến đã sụp đổ.";
        }
      }
      if (embersEl) {
        const colors = isLoss
          ? ["#ef4444", "#b91c1c", "#7f1d1d"]
          : ["#fae39c", "#fbbf24", "#ffffff"];
        embersEl.innerHTML = Array.from({ length: isLoss ? 14 : 26 }, (_, i) => {
          const left = (i * 37) % 100;
          const size = 3 + (i % 4) * 1.6;
          const dur = 2.4 + (i % 5) * 0.65;
          const delay = (i * 0.23) % 2.8;
          const col = colors[i % colors.length];
          const dx = ((i % 2 === 0 ? 1 : -1) * (10 + (i % 5) * 6));
          return `<span class="outcome-ember" style="left:${left}%;width:${size}px;height:${size}px;background:${col};box-shadow:0 0 8px ${col};animation-duration:${dur}s;animation-delay:${delay}s;--dx:${dx}px"></span>`;
        }).join("");
      }

      const statsMap = new Map((factionStats || []).map((s) => [s.teamId, s]));
      const tbl = document.getElementById("cmd-victory-table");
      if (tbl && room?.factions) {
        tbl.innerHTML = room.factions.map((f) => {
          const st = statsMap.get(f.id) || { alive: 0, total: f.usedBots || 0, kills: 0 };
          const genBadge = typeof st.generalsTotal === "number" && st.generalsTotal > 0
            ? (st.generalsAlive > 0
              ? `<span class="victory-gen-badge alive">👑 Tướng sống (${st.generalsAlive}/${st.generalsTotal})</span>`
              : `<span class="victory-gen-badge fallen">💀 Tướng tử trận</span>`)
            : "";
          return `<div class="victory-row" style="--f-color:${escapeHtml(f.color)}"><strong>${escapeHtml(f.name)}${genBadge}</strong><span>Sống: ${st.alive}/${st.total} · Kills: ${st.kills}</span></div>`;
        }).join("");
      }
      const screen = document.getElementById("screen-commander-battle");
      if (screen) screen.classList.remove("war-general-play");
      if (typeof window.openMatchOutcomeCinematic === "function") {
        window.openMatchOutcomeCinematic({
          room,
          winningTeamId,
          factionStats,
          meta,
        });
        return;
      }
      document.getElementById("cmd-victory-modal")?.classList.remove("hidden");
    }

    /* ============================================================
       COORDINATE TRANSFORMS (1:1 Synced with Survev WebGL Camera in Tier 3)
       ============================================================ */
    _isLiveCamActive() {
      return (this.viewMode === "spectate" || this.viewMode === "play") && this.liveCam && (performance.now() - this.liveCam.lastTs < 2000);
    }

    worldToScreen(wx, wy) {
      const w = this.canvas ? this.canvas.clientWidth : window.innerWidth;
      const h = this.canvas ? this.canvas.clientHeight : window.innerHeight;
      if (this._isLiveCamActive()) {
        const sxRatio = w / Math.max(1, this.liveCam.screenW || w);
        const syRatio = h / Math.max(1, this.liveCam.screenH || h);
        return {
          x: (this.liveCam.screenW * 0.5 + (wx - this.liveCam.camX) * this.liveCam.z) * sxRatio,
          y: (this.liveCam.screenH * 0.5 - (wy - this.liveCam.camY) * this.liveCam.z) * syRatio,
        };
      }
      return {
        x: w * 0.5 + (wx - this.cam.x) * this.cam.zoom,
        y: h * 0.5 - (wy - this.cam.y) * this.cam.zoom,
      };
    }

    screenToWorld(sx, sy) {
      const w = this.canvas ? this.canvas.clientWidth : window.innerWidth;
      const h = this.canvas ? this.canvas.clientHeight : window.innerHeight;
      if (this._isLiveCamActive()) {
        const lx = sx * ((this.liveCam.screenW || w) / Math.max(1, w));
        const ly = sy * ((this.liveCam.screenH || h) / Math.max(1, h));
        return {
          x: this.liveCam.camX + (lx - this.liveCam.screenW * 0.5) / Math.max(1e-4, this.liveCam.z),
          y: this.liveCam.camY + (this.liveCam.screenH * 0.5 - ly) / Math.max(1e-4, this.liveCam.z),
        };
      }
      return {
        x: this.cam.x + (sx - w * 0.5) / this.cam.zoom,
        y: this.cam.y - (sy - h * 0.5) / this.cam.zoom,
      };
    }

    _worldToTerrain(wx, wy, tw, th) {
      return { x: (wx / this.mapW) * tw, y: (1 - wy / this.mapH) * th };
    }

    /* ============================================================
       HIGH-RES 2048px STATIC TERRAIN CACHE
       ============================================================ */
    _paintPlaceholderTerrain() {
      const tw = this.terrainCanvas.width;
      const th = this.terrainCanvas.height;
      const ctx = this.terrainCanvas.getContext("2d");
      ctx.fillStyle = "#174257";
      ctx.fillRect(0, 0, tw, th);
      ctx.fillStyle = "#62863a";
      ctx.fillRect(60, 60, tw - 120, th - 120);
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.lineWidth = 2;
      for (let i = 0; i <= tw; i += 128) {
        ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, th); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(tw, i); ctx.stroke();
      }
      this._syncMinimapTerrainCache();
    }

    _syncMinimapTerrainCache() {
      if (!this._minimapTerrainCanvas || !this.terrainCanvas) return;
      const mctx = this._minimapTerrainCanvas.getContext("2d");
      mctx.clearRect(0, 0, this._minimapTerrainCanvas.width, this._minimapTerrainCanvas.height);
      mctx.drawImage(this.terrainCanvas, 0, 0, this._minimapTerrainCanvas.width, this._minimapTerrainCanvas.height);
    }

    _renderTerrainCache(layout) {
      const tw = this.terrainCanvas.width;
      const th = this.terrainCanvas.height;
      const ctx = this.terrainCanvas.getContext("2d");
      const scaleX = tw / (layout.width || 960);
      const scaleY = th / (layout.height || 960);

      ctx.fillStyle = "#1d5572";
      ctx.fillRect(0, 0, tw, th);

      const shore = layout.shoreInset || 16;
      const grass = layout.grassInset || 8;

      ctx.fillStyle = "#d5be87";
      ctx.fillRect(shore * scaleX, shore * scaleY, (layout.width - shore * 2) * scaleX, (layout.height - shore * 2) * scaleY);

      const gInset = shore + grass;
      ctx.fillStyle = layout.mapName === "desert" ? "#c2a15f" : layout.mapName === "woods" ? "#4e7a34" : layout.mapName === "savannah" ? "#7e9647" : "#6c963f";
      ctx.fillRect(gInset * scaleX, gInset * scaleY, (layout.width - gInset * 2) * scaleX, (layout.height - gInset * 2) * scaleY);

      // Tactical satellite grid
      ctx.strokeStyle = "rgba(0, 0, 0, 0.06)";
      ctx.lineWidth = 1.5;
      for (let p = 64; p < layout.width; p += 64) {
        const sx = p * scaleX;
        const sy = p * scaleY;
        ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, th); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, sy); ctx.lineTo(tw, sy); ctx.stroke();
      }

      for (const gp of layout.groundPatches || []) {
        const b = gp.bound;
        if (!b || !b.min || !b.max) continue;
        const p1 = this._worldToTerrain(b.min.x, b.max.y, tw, th);
        const p2 = this._worldToTerrain(b.max.x, b.min.y, tw, th);
        ctx.fillStyle = colorIntToHex(gp.color, "#5c7a38");
        ctx.fillRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y);
      }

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
        ctx.strokeStyle = "#d0b57c";
        ctx.lineWidth = (r.width || 12) * scaleX + 16;
        ctx.stroke();
        ctx.strokeStyle = "#297da1";
        ctx.lineWidth = (r.width || 12) * scaleX;
        ctx.stroke();
        if (r.looped) {
          ctx.fillStyle = "#297da1";
          ctx.fill();
        }
        ctx.restore();
      }

      for (const o of layout.objects || []) {
        const p = this._worldToTerrain(o.pos.x, o.pos.y, tw, th);
        const t = String(o.type || "");
        const s = Number(o.scale || 1) * (tw / 960);
        if (t.includes("bunker") || t.includes("structure")) {
          ctx.fillStyle = "rgba(32, 37, 44, 0.80)";
          ctx.fillRect(p.x - 8 * s, p.y - 8 * s, 16 * s, 16 * s);
          ctx.strokeStyle = "rgba(255,255,255,0.28)";
          ctx.lineWidth = 1.6;
          ctx.strokeRect(p.x - 8 * s, p.y - 8 * s, 16 * s, 16 * s);
        } else if (t.includes("bridge")) {
          ctx.fillStyle = "#8e6d48";
          ctx.fillRect(p.x - 11 * s, p.y - 5 * s, 22 * s, 10 * s);
          ctx.strokeStyle = "rgba(38,24,12,0.5)";
          ctx.lineWidth = 1.4;
          ctx.strokeRect(p.x - 11 * s, p.y - 5 * s, 22 * s, 10 * s);
        } else if (t.includes("building") || t.includes("house") || t.includes("mansion") || t.includes("warehouse") || t.includes("barn") || t.includes("shack") || t.includes("bank") || t.includes("police") || t.includes("hut") || t.includes("saloon") || t.includes("cabin") || t.includes("gazebo") || t.includes("greenhouse") || t.includes("club")) {
          ctx.fillStyle = "rgba(0,0,0,0.24)";
          ctx.fillRect(p.x - 8 * s + 3, p.y - 6 * s + 4, 18 * s, 14 * s);
          ctx.fillStyle = "rgba(96, 70, 52, 0.90)";
          ctx.fillRect(p.x - 9 * s, p.y - 7 * s, 18 * s, 14 * s);
          ctx.fillStyle = "rgba(132, 98, 72, 0.65)";
          ctx.fillRect(p.x - 9 * s, p.y - 7 * s, 18 * s, 5 * s);
          ctx.strokeStyle = "rgba(18, 12, 8, 0.72)";
          ctx.lineWidth = 1.8;
          ctx.strokeRect(p.x - 9 * s, p.y - 7 * s, 18 * s, 14 * s);
        } else if (t.includes("tree")) {
          ctx.beginPath();
          ctx.arc(p.x + 1.5, p.y + 2, 4.3 * s, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(0,0,0,0.18)";
          ctx.fill();
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4.2 * s, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(38, 76, 28, 0.78)";
          ctx.fill();
        } else if (t.includes("bush")) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 3.0 * s, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(46, 98, 34, 0.78)";
          ctx.fill();
        } else if (t.includes("stone") || t.includes("rock")) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 3.2 * s, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(116, 124, 134, 0.88)";
          ctx.fill();
        }
      }

      ctx.save();
      ctx.font = "800 24px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const pl of layout.places || []) {
        const p = this._worldToTerrain(pl.pos.x, pl.pos.y, tw, th);
        ctx.fillStyle = "rgba(0,0,0,0.68)";
        ctx.fillText(pl.name, p.x + 2, p.y + 2);
        ctx.fillStyle = "rgba(255,255,255,0.82)";
        ctx.fillText(pl.name, p.x, p.y);
      }
      ctx.restore();
      this._syncMinimapTerrainCache();
    }

    /* ============================================================
       FORMATION MATH & PER-UNIT COMMAND ISSUANCE
       ============================================================ */
    _computeGridPositions(wx, wy, count, spacingKey = this.deploySpacing) {
      const gap = SPACING_UNITS[spacingKey] || 5.8;
      const n = clampLineCount(count);
      const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
      const rows = Math.ceil(n / cols);
      const out = [];
      for (let i = 0; i < n; i++) {
        const r = Math.floor(i / cols);
        const c = i % cols;
        out.push({
          x: Math.round((wx + (c - (cols - 1) * 0.5) * gap) * 10) / 10,
          y: Math.round((wy + (r - (rows - 1) * 0.5) * gap) * 10) / 10,
        });
      }
      return out;
    }

    _computeLineFormationPositions(p1, p2, count, spacingKey = this.deploySpacing) {
      const n = clampLineCount(count);
      if (n === 1) return [{ x: Math.round(p1.x * 10) / 10, y: Math.round(p1.y * 10) / 10 }];
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len = Math.max(6, Math.hypot(dx, dy));
      const ux = dx / len;
      const uy = dy / len;
      // Normal facing perpendicular to drawn line (toward enemy/center heuristic)
      let nx = -uy;
      let ny = ux;
      const midX = (p1.x + p2.x) * 0.5;
      const midY = (p1.y + p2.y) * 0.5;
      const cx = this.mapW * 0.5 - midX;
      const cy = this.mapH * 0.5 - midY;
      if (nx * cx + ny * cy < 0) { nx = -nx; ny = -ny; }

      const gap = SPACING_UNITS[spacingKey] || 5.8;
      const maxPerRank = Math.max(2, Math.min(18, Math.floor(len / Math.max(3.2, gap * 0.72)) + 1));
      const out = [];
      let placed = 0;
      let rank = 0;
      while (placed < n) {
        const inRank = Math.min(n - placed, maxPerRank);
        for (let i = 0; i < inRank; i++) {
          const t = inRank <= 1 ? 0.5 : i / (inRank - 1);
          const x = p1.x + ux * (len * t) - nx * (rank * gap);
          const y = p1.y + uy * (len * t) - ny * (rank * gap);
          out.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
          placed++;
        }
        rank++;
      }
      out._facing = { nx, ny, midX, midY };
      return out;
    }

    _sampleBrushPositions(points, count) {
      const n = clampLineCount(count);
      if (!points.length) return [];
      if (points.length === 1) return this._computeGridPositions(points[0].x, points[0].y, n);
      const cum = [0];
      let total = 0;
      for (let i = 1; i < points.length; i++) {
        total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
        cum.push(total);
      }
      if (total < 1) return this._computeGridPositions(points[0].x, points[0].y, n);
      const out = [];
      for (let i = 0; i < n; i++) {
        const target = n === 1 ? total * 0.5 : (i / (n - 1)) * total;
        let seg = 1;
        while (seg < cum.length - 1 && cum[seg] < target) seg++;
        const s0 = cum[seg - 1];
        const s1 = cum[seg];
        const t = s1 > s0 ? (target - s0) / (s1 - s0) : 0;
        const x = points[seg - 1].x + (points[seg].x - points[seg - 1].x) * t;
        const y = points[seg - 1].y + (points[seg].y - points[seg - 1].y) * t;
        out.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
      }
      return out;
    }

    _issueMoveOrDeploy(positions, stance = this.activeStance, rippleLabel = null, rippleColor = null) {
      if (!this.view || this.selectedUnitIds.size === 0 || !positions.length) return;
      const unitIds = [...this.selectedUnitIds];
      const cx = positions.reduce((s, p) => s + p.x, 0) / positions.length;
      const cy = positions.reduce((s, p) => s + p.y, 0) / positions.length;

      if (this.view.phase === "deployment") {
        const placements = unitIds.map((uid, i) => ({
          botUnitId: uid,
          x: positions[i % positions.length].x,
          y: positions[i % positions.length].y,
        }));
        this.callbacks.sendWs?.({ type: "commander_deploy", placements });
        this.ripples.push({ x: cx, y: cy, color: "#fae39c", bornAt: performance.now(), ttl: 680, maxR: 26, label: rippleLabel || "DÀN QUÂN" });
        if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
        return;
      }

      const baseOrderId = this.orderSeq++;
      const radius = stance === "hold" ? 14 : 10;
      const unitOrders = unitIds.map((uid, i) => ({
        botUnitId: uid,
        orderId: baseOrderId,
        stance,
        x: positions[i % positions.length].x,
        y: positions[i % positions.length].y,
        radius,
      }));
      const summaryOrder = {
        orderId: baseOrderId,
        stance,
        x: Math.round(cx * 10) / 10,
        y: Math.round(cy * 10) / 10,
        radius,
      };
      this.callbacks.onIssueOrder?.({ unitIds, order: summaryOrder, unitOrders });
      if (stance !== "free") {
        this.ripples.push({
          x: cx,
          y: cy,
          color: rippleColor || STANCE_COLORS[stance] || "#fae39c",
          bornAt: performance.now(),
          ttl: 900,
          maxR: stance === "hold" ? 24 : 32,
          label: rippleLabel || STANCE_LABELS[stance],
        });
      }
    }

    _issueQuickStance(action) {
      if (!this.view) return;
      if (action === "hotspot") {
        this._jumpToHotspot();
        return;
      }
      if (action === "free" && this.selectedUnitIds.size === 0) {
        this.cancelAllMyOrders();
        return;
      }
      if (this.selectedUnitIds.size === 0) {
        this.callbacks.onToast?.("Hãy chọn ít nhất 1 nhóm quân trước.", "");
        return;
      }
      const selected = this._getSelectedAllies();
      if (!selected.length) return;

      if (action === "free") {
        if (this.selectedUnitIds.size === 0) {
          this.cancelAllMyOrders();
          return;
        }
        this.activeStance = "attack_move";
        this._syncStanceUI();
        const unitIds = [...this.selectedUnitIds];
        const baseOrderId = this.orderSeq++;
        const unitOrders = unitIds.map((uid) => ({ botUnitId: uid, orderId: baseOrderId, stance: "free" }));
        this.callbacks.onIssueOrder?.({ unitIds, order: { orderId: baseOrderId, stance: "free" }, unitOrders });
        this.callbacks.onToast?.(`Đã trả quyền AI tự do cho ${unitIds.length} quân.`, "");
        return;
      }
      if (action === "hold") {
        const positions = selected.map((u) => ({ x: Math.round(u.pos.x * 10) / 10, y: Math.round(u.pos.y * 10) / 10 }));
        this._issueMoveOrDeploy(positions, "hold", "CỐ THỦ TẠI CHỖ");
        return;
      }
      if (action === "retreat") {
        const gx = this.view.gas?.posNew?.x ?? this.mapW * 0.5;
        const gy = this.view.gas?.posNew?.y ?? this.mapH * 0.5;
        const positions = this._computeGridPositions(gx, gy, selected.length, "wide");
        this._issueMoveOrDeploy(positions, "force_march", "RÚT LUI AN TOÀN", "#fbbf24");
        return;
      }
      if (action === "rally_spectate") {
        const pos = this._getSpectatedPos();
        if (!pos) return;
        if (this.selectedUnitIds.size > 1) {
          const positions = this._computeGridPositions(pos.x, pos.y, selected.length, "normal");
          this._issueMoveOrDeploy(positions, "force_march", "VIỆN BINH!", "#4ef2e4");
        } else {
          this._rallyNearbyAlliesTo(pos.x, pos.y, null);
        }
        return;
      }
      this.activeStance = action === "force_march" ? "force_march" : "attack_move";
      this._syncStanceUI();
    }

    /* ============================================================
       TACTICAL 5-COMMAND DISPATCH ALGORITHM
       Strict ownership: only this commander's living non-downed bots (never human General).
       ============================================================ */
    _getTacticalAnchorPos(fallbackX, fallbackY) {
      if (this.isWarGeneralMode) {
        const myGen = (this.view?.allies || []).find((a) => a.isWarGeneral && a.commanderId === this.myId && !a.downed && a.health > 0);
        if (myGen) return this._getSmoothUnitPos(myGen);
      }
      const spec = this._getSpectatedPos();
      if (spec) return spec;
      return { x: fallbackX, y: fallbackY };
    }

    _selectTacticalDispatchUnits(kind, wx, wy) {
      const candidates = this._getMyAllies().filter((a) => !a.downed && a.health > 0);
      if (!candidates.length) return { picked: [], targetX: wx, targetY: wy, enemyHit: null };
      const enemies = this.view?.visibleEnemies || [];
      const anchor = this._getTacticalAnchorPos(wx, wy);

      // Find nearest visible enemy to cursor for Attack focus
      let enemyHit = null;
      if (kind === "attack") {
        let bestD = 32;
        for (const e of enemies) {
          const ep = this._getSmoothEnemyPos(e);
          const d = Math.hypot(ep.x - wx, ep.y - wy);
          if (d < bestD) { bestD = d; enemyHit = e; }
        }
      }
      const targetX = enemyHit ? this._getSmoothEnemyPos(enemyHit).x : wx;
      const targetY = enemyHit ? this._getSmoothEnemyPos(enemyHit).y : wy;

      // Choose tactical search center, radii & squad cap per command
      const cfg = {
        rally: { cx: (anchor.x + targetX) * 0.5, cy: (anchor.y + targetY) * 0.5, r1: 65, r2: 95, minP: 3, maxP: 7 },
        attack: { cx: targetX, cy: targetY, r1: 155, r2: 230, minP: 6, maxP: 18 },
        force_march: { cx: anchor.x, cy: anchor.y, r1: 120, r2: 170, minP: 4, maxP: 12 },
        hold: { cx: targetX, cy: targetY, r1: 85, r2: 125, minP: 3, maxP: 8 },
        free: { cx: targetX, cy: targetY, r1: 110, r2: 110, minP: 0, maxP: 60 },
      }[kind] || { cx: targetX, cy: targetY, r1: 100, r2: 150, minP: 3, maxP: 10 };

      const scored = candidates.map((a) => {
        const sp = this._getSmoothUnitPos(a);
        const dist = Math.hypot(sp.x - cfg.cx, sp.y - cfg.cy);
        let score = dist;
        if (kind === "rally") {
          if (a.order?.stance === "hold") score += 75;
          for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if ((e.layer || 0) !== (a.layer || 0)) continue;
            const ep = this._getSmoothEnemyPos(e);
            if (Math.hypot(ep.x - sp.x, ep.y - sp.y) < 18) { score += 45; break; }
          }
        } else if (kind === "attack") {
          const armed = a.weapon && a.weapon !== "fists";
          if (a.health >= 55) score -= 18;
          if (armed) score -= 20;
          else score += 50;
        } else if (kind === "hold") {
          if (a.order?.stance === "hold") score += 55;
        } else if (kind === "free") {
          if (!a.order || a.order.stance === "free") score += 200;
        }
        return { unit: a, sp, dist, score };
      });
      scored.sort((a, b) => a.score - b.score);

      if (kind === "free") {
        const picked = scored.filter((s) => s.dist <= cfg.r1 && s.unit.order && s.unit.order.stance !== "free").slice(0, cfg.maxP);
        return { picked, targetX, targetY, enemyHit: null };
      }
      let picked = scored.filter((s) => s.dist <= cfg.r1).slice(0, cfg.maxP);
      if (picked.length < cfg.minP) {
        picked = scored.filter((s) => s.dist <= cfg.r2).slice(0, cfg.maxP);
      }
      if (picked.length === 0) {
        picked = scored.slice(0, Math.min(4, scored.length));
      }
      return { picked, targetX, targetY, enemyHit };
    }

    _executeTacticalDispatch(kind, wx, wy) {
      if (this.viewOnly || !this.view) return;
      const { picked, targetX, targetY, enemyHit } = this._selectTacticalDispatchUnits(kind, wx, wy);
      if (!picked.length) {
        this.callbacks.onToast?.(kind === "free" ? "Không có bot đang mang lệnh trong vùng này." : "Không còn bot đồng minh khả dụng gần đây.", "");
        return;
      }
      const baseOrderId = this.orderSeq++;
      const unitIds = picked.map((p) => p.unit.botUnitId);
      const now = performance.now();

      if (kind === "free") {
        const unitOrders = unitIds.map((uid) => ({ botUnitId: uid, orderId: baseOrderId, stance: "free" }));
        this.callbacks.onIssueOrder?.({ unitIds, order: { orderId: baseOrderId, stance: "free" }, unitOrders });
        this.ripples.push({ x: targetX, y: targetY, color: "#c084fc", bornAt: now, ttl: 900, maxR: 34, label: `🔓 TỰ DO (${picked.length} BOT)` });
        return;
      }

      let positions;
      let stance = "attack_move";
      let radius = 10;
      let label = "";
      let color = "#fae39c";

      if (kind === "rally") {
        stance = "force_march";
        positions = this._computeGridPositions(targetX, targetY, picked.length, "tight");
        label = `📣 TẬP HỢP (+${picked.length} BOT)`;
        color = "#4ef2e4";
      } else if (kind === "attack") {
        stance = "attack_move";
        const anchor = this._getTacticalAnchorPos(targetX, targetY);
        const dx = targetX - anchor.x;
        const dy = targetY - anchor.y;
        const len = Math.max(1, Math.hypot(dx, dy));
        const rx = -dy / len;
        const ry = dx / len;
        const halfW = Math.min(48, Math.max(16, picked.length * 3.2));
        positions = this._computeLineFormationPositions(
          { x: targetX - rx * halfW, y: targetY - ry * halfW },
          { x: targetX + rx * halfW, y: targetY + ry * halfW },
          picked.length,
          "normal",
        );
        label = enemyHit ? `⚔ TẬP KÍCH ${enemyHit.botLabel || enemyHit.name} (+${picked.length})` : `⚔ TẤN CÔNG (+${picked.length} BOT)`;
        color = "#ef4444";
      } else if (kind === "force_march") {
        stance = "force_march";
        positions = this._computeGridPositions(targetX, targetY, picked.length, "normal");
        label = `⚡ HÀNH QUÂN (+${picked.length} BOT)`;
        color = "#60a5fa";
      } else {
        stance = "hold";
        radius = 14;
        positions = this._computeGridPositions(targetX, targetY, picked.length, "normal");
        label = `🛡 CỐ THỦ (+${picked.length} BOT)`;
        color = "#fbbf24";
      }

      const unitOrders = picked.map((p, i) => ({
        botUnitId: p.unit.botUnitId,
        orderId: baseOrderId,
        stance,
        x: positions[i % positions.length].x,
        y: positions[i % positions.length].y,
        radius,
      }));
      this.callbacks.onIssueOrder?.({
        unitIds,
        order: { orderId: baseOrderId, stance, x: Math.round(targetX * 10) / 10, y: Math.round(targetY * 10) / 10, radius },
        unitOrders,
      });
      this.callbacks.sendWs?.({
        type: "commander_ping",
        kind: kind === "attack" ? "attack" : kind === "hold" ? "danger" : "rally",
        x: Math.round(targetX * 10) / 10,
        y: Math.round(targetY * 10) / 10,
      });
      this.ripples.push({ x: targetX, y: targetY, color, bornAt: now, ttl: 1150, maxR: kind === "attack" ? 54 : 38, label });
      for (const p of picked) {
        this.rallyBeams.push({ fromX: p.sp.x, fromY: p.sp.y, toX: targetX, toY: targetY, color, bornAt: now, ttl: 2200 });
      }
      if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
    }

    /**
     * Legacy helper retained for direct hotkey rally button.
     */
    _rallyNearbyAlliesTo(wx, wy, _enemyHit = null) {
      this._executeTacticalDispatch("rally", wx, wy);
    }

    _jumpToHotspot() {
      const now = performance.now();
      this.hotspots = this.hotspots.filter((h) => now - h.bornAt < h.ttl);
      if (!this.hotspots.length) {
        this.callbacks.onToast?.("Chưa có điểm nóng giao tranh mới.", "");
        return;
      }
      const latest = this.hotspots[this.hotspots.length - 1];
      if (this.viewMode === "spectate") this.exitSpectateToMap({ zoom: 1.9, centerOnLiveCam: false });
      this.cam.x = latest.x;
      this.cam.y = latest.y;
      if (this.cam.zoom < 1.5) this.cam.zoom = 1.85;
      this._clampCam();
      this._updateTierBadge();
    }

    _syncStanceUI() {
      document.querySelectorAll("[data-cmd-action]").forEach((btn) => {
        const act = btn.dataset.cmdAction;
        btn.classList.toggle("active", act === this.activeStance);
      });
    }

    _syncBrushUI() {
      document.getElementById("btn-cmd-brush-mode")?.classList.toggle("active", this.brushMode);
      if (this.canvas) this.canvas.style.cursor = this.brushMode ? "cell" : "crosshair";
    }

    /* ============================================================
       HUD & CONTROL GROUPS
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
        gasInfo.textContent = "Kéo phải để vẽ mặt trận";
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

      const hud = document.getElementById("cmd-factions-hud");
      if (hud && this.room?.factions) {
        const statsMap = new Map((v.factionStats || []).map((s) => [s.teamId, s]));
        const sig = this.room.factions.map((f) => {
          const st = statsMap.get(f.id) || { alive: 0, total: f.usedBots || 0, kills: 0 };
          return `${f.id}:${st.alive}/${st.total}:${st.kills}`;
        }).join("|");
        if (sig !== this._lastFactionsHudSig) {
          this._lastFactionsHudSig = sig;
          hud.innerHTML = this.room.factions.map((f) => {
            const st = statsMap.get(f.id) || { alive: 0, total: f.usedBots || 0, kills: 0 };
            const isMine = f.id === v.factionId;
            return `<div class="cmd-faction-chip" style="--f-color:${escapeHtml(f.color)}${isMine ? ";box-shadow:inset 0 -2px 0 rgba(250,227,156,0.9),0 8px 24px rgba(0,0,0,0.45)" : ""}">
              <span>${escapeHtml(f.name)}${isMine ? " (Bạn)" : ""}</span>
              <span>Sống: ${st.alive}/${st.total}</span>
              <span>Kills: ${st.kills}</span>
            </div>`;
          }).join("");
        }
      }

      const selEl = document.getElementById("cmd-selected-count");
      if (selEl) selEl.textContent = `${this.selectedUnitIds.size} quân đang chọn`;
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
       5-SECTOR RADIAL WHEEL (Attack / Rally / Force March / Hold / Free)
       ============================================================ */
    _computeRadialSector(clientX, clientY) {
      const dx = clientX - this.radial.screenX;
      const dy = clientY - this.radial.screenY;
      if (Math.hypot(dx, dy) < 28) return null;
      // Angle in degrees (-180..180), shifted so Top (-90°) is centered in Sector 0
      let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
      if (deg < 0) deg += 360;
      const idx = Math.floor(((deg + 36) % 360) / 72);
      const sectors = ["attack", "rally", "force_march", "hold", "free"];
      return sectors[idx] || null;
    }

    openRadial(clientX, clientY, worldX, worldY) {
      const wheel = document.getElementById("cmd-radial-wheel");
      if (!wheel) return;
      this.radial = { open: true, mode: "order", screenX: clientX, screenY: clientY, worldX, worldY, hoverDir: null };
      wheel.style.left = `${Math.max(150, Math.min(window.innerWidth - 150, clientX))}px`;
      wheel.style.top = `${Math.max(150, Math.min(window.innerHeight - 150, clientY))}px`;
      document.querySelectorAll("#cmd-radial-wheel .radial-slice").forEach((el) => el.classList.remove("active"));
      const center = document.getElementById("rad-center-lbl");
      if (center) center.textContent = "HỦY";
      wheel.classList.remove("hidden");
    }

    closeRadial() {
      this.radial.open = false;
      this.radial.hoverDir = null;
      document.querySelectorAll("#cmd-radial-wheel .radial-slice").forEach((el) => el.classList.remove("active"));
      document.getElementById("cmd-radial-wheel")?.classList.add("hidden");
    }

    _executeRadialDir(dir) {
      const { worldX, worldY } = this.radial;
      this.closeRadial();
      if (!dir) return;
      // In War General play mode, Commander spectate mode, or Rally command, use smart tactical dispatch!
      if (this.viewMode === "play" || this.viewMode === "spectate" || dir === "rally" || this.selectedUnitIds.size === 0) {
        this._executeTacticalDispatch(dir, worldX, worldY);
        return;
      }
      // On Tactical Map with explicit unit selection, command the exact selected squad
      if (dir === "free") {
        this._issueQuickStance("free");
      } else {
        const pos = this._computeGridPositions(worldX, worldY, this.selectedUnitIds.size, this.deploySpacing);
        this._issueMoveOrDeploy(pos, dir);
      }
    }

    /* ============================================================
       INPUT LISTENERS
       ============================================================ */
    _bindEvents() {
      window.addEventListener("resize", () => { if (this.active) this._resize(); });

      // Listen for 60fps camera sync from embedded Survev WebGL iframe
      window.addEventListener("message", (ev) => {
        if (!this.active) return;
        const msg = ev.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "cmd_bridge_ready") {
          this.applyKeybinds(this.keybinds);
          if (this.viewMode === "spectate") {
            this.liveFallbackFollowId = 0;
            this._showLiveFrame();
            if (this.spectateTargetId > 0) {
              this.liveFrame?.contentWindow?.postMessage({ type: "cmd_select_player", playerId: this.spectateTargetId }, "*");
            }
          }
          return;
        }
        if (msg.type === "cmd_toggle_tactical_map") {
          this.toggleTacticalMap({ carryKeys: msg.heldMoveKeys });
          return;
        }
        if (msg.type === "cmd_cancel_all_orders") {
          this.cancelAllMyOrders();
          return;
        }
        if (msg.type === "cmd_radial_open") {
          this.openRadial(Number(msg.screenX) || window.innerWidth * 0.5, Number(msg.screenY) || window.innerHeight * 0.5, Number(msg.worldX) || 480, Number(msg.worldY) || 480);
          return;
        }
        if (msg.type === "cmd_radial_move" && this.radial.open) {
          const nextDir = this._computeRadialSector(Number(msg.screenX) || 0, Number(msg.screenY) || 0);
          this.radial.hoverDir = nextDir;
          document.querySelectorAll("#cmd-radial-wheel .radial-slice").forEach((el) => {
            el.classList.toggle("active", el.dataset.rdir === nextDir);
          });
          return;
        }
        if (msg.type === "cmd_radial_release" && this.radial.open) {
          const finalDir = this.radial.hoverDir || this._computeRadialSector(Number(msg.screenX) || 0, Number(msg.screenY) || 0);
          if (finalDir) this._executeRadialDir(finalDir);
          else this.closeRadial();
          return;
        }
        if (msg.type === "cmd_cam_sync") {
          this.liveCam = {
            camX: Number(msg.camX) || 480,
            camY: Number(msg.camY) || 480,
            z: Math.max(0.1, Number(msg.z) || 16),
            screenW: Number(msg.screenW) || window.innerWidth,
            screenH: Number(msg.screenH) || window.innerHeight,
            activePlayerId: Number(msg.activePlayerId) || 0,
            spectating: Boolean(msg.spectating),
            lastTs: performance.now(),
          };
          if (this.viewMode === "spectate") {
            this.liveFallbackFollowId = 0;
            if (this.liveFrame?.classList.contains("hidden") || !this.liveFrame?.classList.contains("live-visible")) {
              this._showLiveFrame();
            }
          }
        }
      });

      window.addEventListener("keydown", (e) => {
        if (!this.active) return;
        const tag = e.target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        const k = e.key.toLowerCase();

        // In War General Tactical Map mode, WASD (or configured Move keys) ALWAYS control the General, NEVER pan the map!
        if (this.isWarGeneralMode && this.viewMode === "map" && this._getMoveKeyCodes().has(e.keyCode)) {
          this._heldForwardedKeys.add(e.keyCode);
          try {
            this.liveFrame?.contentWindow?.postMessage({ type: "cmd_forward_key", keyCode: e.keyCode, down: true }, "*");
          } catch { /* ignore */ }
          return;
        }

        if (k === " ") {
          e.preventDefault();
          if (!e.repeat) this._jumpToHotspot();
          this.spaceHeld = true;
          return;
        }
        this.keysDown.add(k);

        if (this._getTacticalMapKeyCode() > 0 && e.keyCode === this._getTacticalMapKeyCode()) {
          e.preventDefault();
          this.toggleTacticalMap();
        } else if (!this.viewOnly && this._getCancelOrdersKeyCode() > 0 && e.keyCode === this._getCancelOrdersKeyCode()) {
          e.preventDefault();
          this.cancelAllMyOrders();
        } else if (k === "escape") {
          this.closeRadial();
          if (this.brushMode) { this.brushMode = false; this._syncBrushUI(); }
          else if (this.viewMode === "spectate") this.exitSpectateToMap({ centerOnLiveCam: false });
          else { this.selectedUnitIds.clear(); this._updateHud(); this._renderSquadDock(); }
        } else if (k === "k" && !this.isWarGeneralMode) {
          this.spectateKillLeader();
        } else if (k === "b" && !this.viewOnly && this.view?.phase === "deployment") {
          this.brushMode = !this.brushMode;
          this._syncBrushUI();
        } else if ((k === "tab" || k === "q" || k === "e") && !this.isWarGeneralMode) {
          if (this.viewMode === "spectate" || this.viewOnly) {
            e.preventDefault();
            this.stepSpectate(k === "q" ? -1 : 1);
          }
        } else if (!this.viewOnly && k === "f" && this.viewMode === "spectate") {
          this._issueQuickStance("rally_spectate");
        } else if (!this.viewOnly && k === "r" && this.view?.phase === "combat") {
          this._issueQuickStance("retreat");
        } else if (!this.viewOnly && k === "h" && this.view?.phase === "combat") {
          this._issueQuickStance("hold");
        } else if (!this.viewOnly && k === "m" && this.view?.phase === "combat") {
          this._issueQuickStance("force_march");
        } else if (!this.viewOnly && k === "v") {
          const w = this.screenToWorld(this.pointerScreen.x, this.pointerScreen.y);
          this.openRadial(this.pointerScreen.x, this.pointerScreen.y, w.x, w.y);
        } else if (!this.viewOnly && e.ctrlKey && k === "a") {
          e.preventDefault();
          this.selectedUnitIds.clear();
          for (const a of this._getMyAllies()) this.selectedUnitIds.add(a.botUnitId);
          this._updateHud();
          this._renderSquadDock();
        } else if (!this.viewOnly && ["1", "2", "3", "4", "5"].includes(k)) {
          const num = Number(k);
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            this.controlGroups[num] = [...this.selectedUnitIds];
            this._updateControlGroupButtons();
            this.callbacks.onToast?.(`Đã lưu Nhóm ${num} (${this.selectedUnitIds.size} quân).`, "");
          } else {
            this._recallControlGroup(num);
          }
        }
      });

      window.addEventListener("keyup", (e) => {
        if (this._heldForwardedKeys.has(e.keyCode)) {
          this._heldForwardedKeys.delete(e.keyCode);
          try {
            this.liveFrame?.contentWindow?.postMessage({ type: "cmd_forward_key", keyCode: e.keyCode, down: false }, "*");
          } catch { /* ignore */ }
        }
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
          this.pointerScreen = { x: sx, y: sy };

          const cancelBind = this._getCancelOrdersBind();
          if (!this.viewOnly && cancelBind && cancelBind.type === 2 && e.button === cancelBind.code) {
            e.preventDefault();
            this.cancelAllMyOrders();
            return;
          }

          if (e.button === 2) {
            if (this.viewOnly) return;
            if (e.shiftKey && this.selectedUnitIds.size > 0) {
              this.dragMode = "formation";
              this.dragStart = { x: sx, y: sy };
              this.dragCur = { x: sx, y: sy };
              this.dragWorldStart = w;
              this.dragWorldCur = w;
              return;
            }
            this.openRadial(e.clientX, e.clientY, w.x, w.y);
            return;
          }

          if (this.radial.open && e.button === 0) {
            this.closeRadial();
            return;
          }

          if (e.button === 1 || (e.button === 0 && this.spaceHeld && this.viewMode === "map")) {
            this.dragMode = "pan";
            this.dragStart = { x: e.clientX, y: e.clientY };
            this.panCamStart = { x: this.cam.x, y: this.cam.y };
            return;
          }

          if (e.button === 0) {
            if (this.viewOnly) {
              // Observer Mode: left-drag pans map smoothly; quick click triggers double-click spectate
              this.dragMode = "pan";
              this.dragStart = { x: e.clientX, y: e.clientY };
              this.dragCur = { x: sx, y: sy };
              this._obsClickStart = { x: sx, y: sy, moved: false };
              this.panCamStart = { x: this.cam.x, y: this.cam.y };
              return;
            }
            // Paint Brush Deploy Mode
            if (this.brushMode && this.view?.phase === "deployment" && this.selectedUnitIds.size > 0) {
              this.dragMode = "brush";
              this.brushPoints = [w];
              return;
            }
            // Deployment Squad Anchor Handle drag
            if (this.view?.phase === "deployment" && this.viewMode === "map") {
              const anchor = this._findAnchorAt(sx, sy);
              if (anchor) {
                const startPosMap = new Map();
                for (const u of anchor.squad.units) {
                  startPosMap.set(u.botUnitId, { x: u.pos.x, y: u.pos.y });
                }
                this.selectedUnitIds = new Set(anchor.unitIds);
                this.anchorDragSquad = { unitIds: anchor.unitIds, startPosMap, origCx: anchor.cx, origCy: anchor.cy };
                this.dragMode = "anchor";
                this.dragWorldStart = w;
                this.dragWorldCur = w;
                this._updateHud();
                this._renderSquadDock();
                return;
              }
            }
            this.dragMode = "box";
            this.dragStart = { x: sx, y: sy };
            this.dragCur = { x: sx, y: sy };
          }
        });

        window.addEventListener("pointermove", (e) => {
          if (!this.active) return;
          const rect = this.canvas.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          this.pointerScreen = { x: sx, y: sy };
          const w = this.screenToWorld(sx, sy);

          if (this.radial.open) {
            const nextDir = this._computeRadialSector(e.clientX, e.clientY);
            this.radial.hoverDir = nextDir;
            document.querySelectorAll("#cmd-radial-wheel .radial-slice").forEach((el) => {
              el.classList.toggle("active", el.dataset.rdir === nextDir);
            });
          }

          if (this.dragMode === "pan") {
            const dx = e.clientX - this.dragStart.x;
            const dy = e.clientY - this.dragStart.y;
            this.cam.x = this.panCamStart.x - dx / this.cam.zoom;
            this.cam.y = this.panCamStart.y + dy / this.cam.zoom;
            this._clampCam();
          } else if (this.dragMode === "box") {
            this.dragCur = { x: sx, y: sy };
          } else if (this.dragMode === "formation") {
            this.dragCur = { x: sx, y: sy };
            this.dragWorldCur = w;
          } else if (this.dragMode === "anchor") {
            this.dragWorldCur = w;
          } else if (this.dragMode === "brush") {
            const last = this.brushPoints[this.brushPoints.length - 1];
            if (!last || Math.hypot(w.x - last.x, w.y - last.y) >= 4) {
              this.brushPoints.push(w);
            }
          } else {
            this.hoverBot = this.viewOnly
              ? this._findNearestAnyPlayerScreen(sx, sy, MAGNETIC_HIT_PX)
              : this._findNearestMyAllyScreen(sx, sy, MAGNETIC_HIT_PX);
          }
        });

        window.addEventListener("pointerup", (e) => {
          if (!this.active) return;
          if (e.button === 2 && this.radial.open) {
            if (this.radial.hoverDir) {
              this._executeRadialDir(this.radial.hoverDir);
            } else {
              this.closeRadial();
            }
            return;
          }
          if (!this.dragMode) return;

          if (this.dragMode === "pan") {
            if (this.viewOnly && this._obsClickStart) {
              const d = Math.hypot(e.clientX - this.dragStart.x, e.clientY - this.dragStart.y);
              if (d <= 6) {
                this._handleLeftClick(this._obsClickStart.x, this._obsClickStart.y, e.shiftKey, e.ctrlKey || e.metaKey);
              }
              this._obsClickStart = null;
            }
            this.dragMode = null;
            return;
          }
          if (this.dragMode === "formation") {
            const distPx = Math.hypot(this.dragCur.x - this.dragStart.x, this.dragCur.y - this.dragStart.y);
            if (distPx > 22) {
              // Formation Line-Drag!
              const positions = this._computeLineFormationPositions(this.dragWorldStart, this.dragWorldCur, this.selectedUnitIds.size, this.deploySpacing);
              this._issueMoveOrDeploy(positions, this.activeStance, this.view?.phase === "deployment" ? "XẾP MẶT TRẬN" : "DÀN ĐỘI HÌNH");
            } else {
              // Quick Right-Click: Focus Target on enemy OR spaced move
              const enemyHit = this._findNearestEnemyScreen(this.dragStart.x, this.dragStart.y, MAGNETIC_HIT_PX);
              if (enemyHit && this.view?.phase === "combat") {
                const ep = this._getSmoothEnemyPos(enemyHit);
                const positions = this._computeGridPositions(ep.x, ep.y, this.selectedUnitIds.size, "tight");
                this._issueMoveOrDeploy(positions, "attack_move", `TẬP TRUNG: ${enemyHit.botLabel || enemyHit.name}`, "#ef4444");
              } else {
                const positions = this._computeGridPositions(this.dragWorldStart.x, this.dragWorldStart.y, this.selectedUnitIds.size, this.deploySpacing);
                this._issueMoveOrDeploy(positions, this.activeStance);
              }
            }
            this.dragMode = null;
            return;
          }
          if (this.dragMode === "anchor" && this.anchorDragSquad) {
            const dx = this.dragWorldCur.x - this.dragWorldStart.x;
            const dy = this.dragWorldCur.y - this.dragWorldStart.y;
            if (Math.hypot(dx, dy) > 1.5) {
              const placements = this.anchorDragSquad.unitIds.map((uid) => {
                const p0 = this.anchorDragSquad.startPosMap.get(uid);
                return { botUnitId: uid, x: Math.round((p0.x + dx) * 10) / 10, y: Math.round((p0.y + dy) * 10) / 10 };
              });
              this.callbacks.sendWs?.({ type: "commander_deploy", placements });
              this.ripples.push({ x: this.anchorDragSquad.origCx + dx, y: this.anchorDragSquad.origCy + dy, color: "#fae39c", bornAt: performance.now(), ttl: 650, maxR: 28, label: "DỜI CỤM QUÂN" });
            }
            this.anchorDragSquad = null;
            this.dragMode = null;
            return;
          }
          if (this.dragMode === "brush") {
            const positions = this._sampleBrushPositions(this.brushPoints, this.selectedUnitIds.size);
            if (positions.length) {
              this._issueMoveOrDeploy(positions, "attack_move", "RẢI ĐỘI HÌNH");
            }
            this.brushPoints = [];
            this.dragMode = null;
            return;
          }
          if (this.dragMode === "box") {
            const dist = Math.hypot(this.dragCur.x - this.dragStart.x, this.dragCur.y - this.dragStart.y);
            if (dist > 6) {
              this._boxSelect(this.dragStart.x, this.dragStart.y, this.dragCur.x, this.dragCur.y, e.shiftKey);
            } else {
              this._handleLeftClick(this.dragStart.x, this.dragStart.y, e.shiftKey, e.ctrlKey || e.metaKey);
            }
            this.dragMode = null;
          }
        });

        window.addEventListener("pointercancel", () => {
          if (this.radial.open) this.closeRadial();
          this.dragMode = null;
        });
        window.addEventListener("blur", () => {
          if (this.radial.open) this.closeRadial();
          if (this._heldForwardedKeys.size > 0) {
            this._heldForwardedKeys.clear();
            try {
              this.liveFrame?.contentWindow?.postMessage({ type: "cmd_clear_keys" }, "*");
            } catch { /* ignore */ }
          }
          this.keysDown.clear();
          this.spaceHeld = false;
          this.dragMode = null;
        });

        this.canvas.addEventListener("wheel", (e) => {
          if (!this.active) return;
          e.preventDefault();
          const rect = this.canvas.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;

          // Tier 3 -> Scroll Out smoothly returns to Tier 2 at exact bot position!
          if (this.viewMode === "spectate") {
            if (e.deltaY > 0) {
              this.exitSpectateToMap({ zoom: 2.65, centerOnLiveCam: true });
            }
            return;
          }

          // Zoom Detent at Max Tactical Zoom (3.6x) -> 2 deliberate scroll-in ticks enters Live Spectate
          // Disabled in War General mode (no bot spectating allowed)
          if (!this.isWarGeneralMode && e.deltaY < 0 && this.cam.zoom >= MAX_TACTICAL_ZOOM - 0.04) {
            const near = this._findNearestMyAllyScreen(sx, sy, 120) || this._findNearestMyAllyScreen(rect.width * 0.5, rect.height * 0.5, 160);
            const now = performance.now();
            if (near) {
              this.detentBot = near;
              const hint = document.getElementById("cmd-detent-hint");
              if (hint) {
                hint.textContent = `Cuộn thêm 1 nấc hoặc Double-click để nhập góc nhìn [${near.botLabel || near.name}]`;
                hint.classList.remove("hidden");
              }
              if (now - this.detentLastTs < 950) {
                this.detentCount++;
              } else {
                this.detentCount = 1;
              }
              this.detentLastTs = now;
              if (this.detentCount >= 2) {
                this.detentCount = 0;
                void this.enterSpectate(near.id);
              }
            }
            return;
          }

          this.detentCount = 0;
          this.detentBot = null;
          document.getElementById("cmd-detent-hint")?.classList.add("hidden");

          const before = this.screenToWorld(sx, sy);
          const factor = e.deltaY < 0 ? 1.15 : 0.87;
          this.cam.zoom = Math.max(this.cam.minZoom, Math.min(this.cam.maxZoom, this.cam.zoom * factor));
          const after = this.screenToWorld(sx, sy);
          this.cam.x += before.x - after.x;
          this.cam.y += before.y - after.y;
          this._clampCam();
          this._updateTierBadge();
        }, { passive: false });
      }

      document.querySelectorAll("#cmd-radial-wheel .radial-slice").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this._executeRadialDir(btn.dataset.rdir);
        });
      });

      if (this.minimap) {
        const jumpFromEvent = (e) => {
          const rect = this.minimap.getBoundingClientRect();
          const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
          const targetPos = { x: nx * this.mapW, y: (1 - ny) * this.mapH };
          if (this.viewMode === "play") {
            this.exitPlayModeToMap({ centerOnPos: targetPos });
            return;
          }
          if (this.viewMode === "spectate") this.exitSpectateToMap({ zoom: 1.5, centerOnLiveCam: false });
          this.cam.x = targetPos.x;
          this.cam.y = targetPos.y;
          this._clampCam();
          this._updateTierBadge();
        };
        this.minimap.addEventListener("pointerdown", (e) => { this.dragMode = "minimap"; jumpFromEvent(e); });
        window.addEventListener("pointermove", (e) => { if (this.dragMode === "minimap") jumpFromEvent(e); });
        window.addEventListener("pointerup", () => { if (this.dragMode === "minimap") this.dragMode = null; });
      }

      // Deployment presets (apply to selected squad or ALL owned) + spacing + brush
      document.querySelectorAll("[data-deploy-preset]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const payload = {
            type: "commander_deploy",
            preset: btn.dataset.deployPreset,
            spacing: this.deploySpacing,
          };
          if (this.selectedUnitIds.size > 0 && this.selectedUnitIds.size < this._getMyAllies().length) {
            payload.botUnitIds = [...this.selectedUnitIds];
          }
          this.callbacks.sendWs?.(payload);
          if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
        });
      });
      document.querySelectorAll("[data-deploy-spacing]").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.deploySpacing = btn.dataset.deploySpacing || "normal";
          document.querySelectorAll("[data-deploy-spacing]").forEach((b) => b.classList.toggle("active", b === btn));
        });
      });
      document.getElementById("btn-cmd-brush-mode")?.addEventListener("click", () => {
        this.brushMode = !this.brushMode;
        this._syncBrushUI();
      });
      document.getElementById("btn-cmd-deploy-ready")?.addEventListener("click", () => {
        this._myReady = !this._myReady;
        this.callbacks.sendWs?.({ type: "commander_deploy_ready", ready: this._myReady });
        this._updateHud();
      });

      // Spectate Field Bar buttons
      document.getElementById("btn-cmd-spec-prev")?.addEventListener("click", () => this.stepSpectate(-1));
      document.getElementById("btn-cmd-spec-next")?.addEventListener("click", () => this.stepSpectate(1));
      document.getElementById("btn-cmd-spec-rally")?.addEventListener("click", () => this._issueQuickStance("rally_spectate"));
      document.getElementById("btn-cmd-spec-map")?.addEventListener("click", () => this.exitSpectateToMap({ centerOnLiveCam: false }));

      // Bottom Stance Quick Bar
      document.querySelectorAll("[data-cmd-action]").forEach((btn) => {
        btn.addEventListener("click", () => this._issueQuickStance(btn.dataset.cmdAction));
      });

      // Observer Bottom Bar
      document.querySelectorAll("[data-obs-action]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const act = btn.dataset.obsAction;
          if (act === "hotspot") this._jumpToHotspot();
          else if (act === "kill_leader") this.spectateKillLeader();
          else if (act === "prev") this.stepSpectate(-1);
          else if (act === "next") this.stepSpectate(1);
          else if (act === "toggle_map") this.toggleSpectateMode();
        });
      });

      // Control groups 1..5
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
        const allies = this._getSelectedAllies();
        if (allies.length) {
          if (this.viewMode === "spectate") {
            void this.enterSpectate(allies[0].id);
          } else {
            this.cam.x = allies.reduce((s, a) => s + a.pos.x, 0) / allies.length;
            this.cam.y = allies.reduce((s, a) => s + a.pos.y, 0) / allies.length;
            this._clampCam();
          }
        }
      }
      this.lastGroupTap = { num, ts: now };
      this._updateHud();
      this._renderSquadDock();
    }

    _findAnchorAt(sx, sy) {
      for (const an of this._renderedAnchors) {
        if (Math.hypot(sx - an.sx, sy - an.sy) <= 18) return an;
      }
      return null;
    }

    _findBannerAt(sx, sy) {
      for (const bn of this._renderedBanners) {
        if (sx >= bn.sx - bn.w * 0.5 && sx <= bn.sx + bn.w * 0.5 && sy >= bn.sy - bn.h * 0.5 && sy <= bn.sy + bn.h * 0.5) {
          return bn;
        }
      }
      return null;
    }

    _findNearestMyAllyScreen(sx, sy, maxPx) {
      let best = null;
      let bestD = maxPx;
      for (const a of this._getMyAllies()) {
        const sp = this._getSmoothUnitPos(a);
        const sc = this.worldToScreen(sp.x, sp.y);
        const d = Math.hypot(sc.x - sx, sc.y - sy);
        if (d < bestD) { bestD = d; best = a; }
      }
      return best;
    }

    _findNearestEnemyScreen(sx, sy, maxPx) {
      let best = null;
      let bestD = maxPx;
      for (const e of this.view?.visibleEnemies || []) {
        const sp = this._getSmoothEnemyPos(e);
        const sc = this.worldToScreen(sp.x, sp.y);
        const d = Math.hypot(sc.x - sx, sc.y - sy);
        if (d < bestD) { bestD = d; best = e; }
      }
      return best;
    }

    _boxSelect(x1, y1, x2, y2, additive) {
      const minX = Math.min(x1, x2);
      const maxX = Math.max(x1, x2);
      const minY = Math.min(y1, y2);
      const maxY = Math.max(y1, y2);
      if (!additive) this.selectedUnitIds.clear();
      for (const a of this._getMyAllies()) {
        const sp = this._getSmoothUnitPos(a);
        const sc = this.worldToScreen(sp.x, sp.y);
        if (sc.x >= minX && sc.x <= maxX && sc.y >= minY && sc.y <= maxY) {
          this.selectedUnitIds.add(a.botUnitId);
        }
      }
      this._updateHud();
      this._renderSquadDock();
      if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
    }

    _findNearestAnyPlayerScreen(sx, sy, maxPx) {
      let best = null;
      let bestD = maxPx;
      for (const a of this.view?.allies || []) {
        const sp = this._getSmoothUnitPos(a);
        const sc = this.worldToScreen(sp.x, sp.y);
        const d = Math.hypot(sc.x - sx, sc.y - sy);
        if (d < bestD) { bestD = d; best = a; }
      }
      return best;
    }

    // LEFT CLICK = Select / Spectate / Move / Tier 3 Direct Nearby Rally
    _handleLeftClick(sx, sy, additive, ctrlSelectType) {
      const now = performance.now();

      // Observer Mode: click/double-click ANY faction banner or bot to enter Live Spectate
      if (this.viewOnly) {
        if (this.viewMode === "map" && this.cam.zoom < TIER1_MAX_ZOOM + 0.1) {
          const bn = this._findBannerAt(sx, sy);
          if (bn) {
            if (this.lastClickTarget.kind === "banner" && this.lastClickTarget.id === bn.squad.key && now - this.lastClickTarget.ts < 360) {
              void this.enterSpectate(bn.leadId);
            }
            this.lastClickTarget = { kind: "banner", id: bn.squad.key, ts: now };
            return;
          }
        }
        const anyHit = this._findNearestAnyPlayerScreen(sx, sy, MAGNETIC_HIT_PX);
        if (anyHit) {
          if (this.lastClickTarget.kind === "unit" && this.lastClickTarget.id === String(anyHit.id) && now - this.lastClickTarget.ts < 360) {
            void this.enterSpectate(anyHit.id);
            this.lastClickTarget = { kind: "", id: "", ts: 0 };
            return;
          }
          this.lastClickTarget = { kind: "unit", id: String(anyHit.id), ts: now };
        }
        return;
      }

      // 1. Check Tier 1 Squad Cluster Banners first
      if (this.viewMode === "map" && this.cam.zoom < TIER1_MAX_ZOOM + 0.1) {
        const bn = this._findBannerAt(sx, sy);
        if (bn) {
          if (!additive) this.selectedUnitIds.clear();
          bn.unitIds.forEach((id) => this.selectedUnitIds.add(id));
          if (!this.isWarGeneralMode && this.lastClickTarget.kind === "banner" && this.lastClickTarget.id === bn.squad.key && now - this.lastClickTarget.ts < 360) {
            void this.enterSpectate(bn.leadId);
          }
          this.lastClickTarget = { kind: "banner", id: bn.squad.key, ts: now };
          this._updateHud();
          this._renderSquadDock();
          if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
          return;
        }
      }

      // 2. Magnetic hit-test on individual bot (24px snap!)
      const hit = this._findNearestMyAllyScreen(sx, sy, MAGNETIC_HIT_PX);
      if (hit) {
        if (!this.isWarGeneralMode && this.lastClickTarget.kind === "unit" && this.lastClickTarget.id === hit.botUnitId && now - this.lastClickTarget.ts < 360) {
          // Double-click -> Instant Live Survev Spectate!
          void this.enterSpectate(hit.id);
          this.lastClickTarget = { kind: "", id: "", ts: 0 };
          return;
        }
        if (this.viewMode === "spectate") {
          // Left-click in spectate mode NEVER rallies bots (use Right-Click Radial -> Rally!).
          this.lastClickTarget = { kind: "unit", id: hit.botUnitId, ts: now };
          return;
        }
        if (ctrlSelectType) {
          const base = baseBotLabel(hit);
          if (!additive) this.selectedUnitIds.clear();
          for (const a of this._getMyAllies()) {
            if (baseBotLabel(a) === base) this.selectedUnitIds.add(a.botUnitId);
          }
        } else {
          if (!additive) this.selectedUnitIds.clear();
          this.selectedUnitIds.add(hit.botUnitId);
        }
        this.lastClickTarget = { kind: "unit", id: hit.botUnitId, ts: now };
        this._updateHud();
        this._renderSquadDock();
        if (this.callbacks.onSelectSfx) this.callbacks.onSelectSfx();
        return;
      }

      // 3. In Spectate / Play mode, left-click on ground NEVER rallies bots (use Right-Click Radial -> Rally!)
      if (this.viewMode === "spectate" || this.viewMode === "play") {
        return;
      }

      // 4. Map mode ground / enemy click with units selected -> move or focus target immediately!
      if (this.selectedUnitIds.size > 0) {
        const enemyHit = this._findNearestEnemyScreen(sx, sy, MAGNETIC_HIT_PX);
        if (enemyHit && this.view?.phase === "combat") {
          const ep = this._getSmoothEnemyPos(enemyHit);
          const positions = this._computeGridPositions(ep.x, ep.y, this.selectedUnitIds.size, "tight");
          this._issueMoveOrDeploy(positions, "attack_move", `TẬP TRUNG: ${enemyHit.botLabel || enemyHit.name}`, "#ef4444");
        } else {
          const w = this.screenToWorld(sx, sy);
          const positions = this._computeGridPositions(w.x, w.y, this.selectedUnitIds.size, this.deploySpacing);
          this._issueMoveOrDeploy(positions, this.activeStance);
        }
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
       60FPS RENDER LOOP & SMOOTH INTERPOLATION
       ============================================================ */
    _startLoop() {
      if (this._rafId) cancelAnimationFrame(this._rafId);
      this._lastFrameTs = performance.now();
      const tick = (ts) => {
        if (!this.active) return;
        const dt = Math.min(0.05, (ts - this._lastFrameTs) / 1000);
        this._lastFrameTs = ts;
        this._stepInterpolation(dt);
        this._stepCamera(dt);
        this._renderMain(ts);
        this._renderMinimap(ts);
        this._rafId = requestAnimationFrame(tick);
      };
      this._rafId = requestAnimationFrame(tick);
    }

    _stepInterpolation(dt) {
      const v = this.view;
      if (!v) return;
      const alpha = 1 - Math.exp(-16 * dt);
      for (const a of v.allies || []) {
        let s = this._unitSmooth.get(a.id);
        if (!s) {
          s = { x: a.pos.x, y: a.pos.y, dx: a.dir?.x ?? 1, dy: a.dir?.y ?? 0 };
          this._unitSmooth.set(a.id, s);
        } else {
          s.x += (a.pos.x - s.x) * alpha;
          s.y += (a.pos.y - s.y) * alpha;
          if (a.dir) {
            s.dx += (a.dir.x - s.dx) * alpha;
            s.dy += (a.dir.y - s.dy) * alpha;
          }
        }
      }
      for (const e of v.visibleEnemies || []) {
        let s = this._enemySmooth.get(e.id);
        if (!s) {
          s = { x: e.pos.x, y: e.pos.y, dx: e.dir?.x ?? 1, dy: e.dir?.y ?? 0 };
          this._enemySmooth.set(e.id, s);
        } else {
          s.x += (e.pos.x - s.x) * alpha;
          s.y += (e.pos.y - s.y) * alpha;
          if (e.dir) {
            s.dx += (e.dir.x - s.dx) * alpha;
            s.dy += (e.dir.y - s.dy) * alpha;
          }
        }
      }
    }

    _stepCamera(dt) {
      // Graceful fallback follow-cam when iframe live spectate isn't connected yet
      if (this.viewMode === "spectate" && !this._isLiveCamActive() && this.liveFallbackFollowId) {
        const u = (this.view?.allies || []).find((a) => a.id === this.liveFallbackFollowId);
        if (u) {
          const sp = this._getSmoothUnitPos(u);
          this.cam.x += (sp.x - this.cam.x) * (1 - Math.exp(-8 * dt));
          this.cam.y += (sp.y - this.cam.y) * (1 - Math.exp(-8 * dt));
          this.cam.zoom = MAX_TACTICAL_ZOOM;
        }
        return;
      }
      if (this.viewMode === "spectate" || this.viewMode === "play") return;
      const speed = 490 / this.cam.zoom;
      let moved = false;
      // In War General mode, WASD controls the General character — only Arrow keys pan the Tactical Map!
      const allowWasdPan = !this.isWarGeneralMode;
      if ((allowWasdPan && this.keysDown.has("w")) || this.keysDown.has("arrowup")) { this.cam.y += speed * dt; moved = true; }
      if ((allowWasdPan && this.keysDown.has("s")) || this.keysDown.has("arrowdown")) { this.cam.y -= speed * dt; moved = true; }
      if ((allowWasdPan && this.keysDown.has("a")) || this.keysDown.has("arrowleft")) { this.cam.x -= speed * dt; moved = true; }
      if ((allowWasdPan && this.keysDown.has("d")) || this.keysDown.has("arrowright")) { this.cam.x += speed * dt; moved = true; }
      if (moved) this._clampCam();
    }

    _renderFogCanvas(now = performance.now(), minIntervalMs = 66) {
      if (now - this._lastFogRenderTs < minIntervalMs) return;
      this._lastFogRenderTs = now;

      const fw = this.fogCanvas.width;
      const fh = this.fogCanvas.height;
      const fctx = this.fogCtx;

      fctx.globalCompositeOperation = "source-over";
      fctx.globalAlpha = 1;
      fctx.clearRect(0, 0, fw, fh);
      fctx.fillStyle = "rgba(4, 8, 15, 0.86)";
      fctx.fillRect(0, 0, fw, fh);

      // 1 single drawImage for explored shroud (replaces 14,400 fillRects!)
      fctx.globalCompositeOperation = "destination-out";
      if (this._exploredMaskCanvas) {
        fctx.globalAlpha = 0.46;
        fctx.drawImage(this._exploredMaskCanvas, 0, 0, fw, fh);
      }

      // Blit pre-rendered soft vision circle stamp (0 gradient allocations!)
      fctx.globalAlpha = 1;
      const allies = this.view?.allies || [];
      const sx = fw / this.mapW;
      const sy = fh / this.mapH;
      const stamp = this._visionStampCanvas;
      if (stamp) {
        for (let i = 0; i < allies.length; i++) {
          const a = allies[i];
          if (!a || (a.health <= 0 && !a.downed)) continue;
          const sp = this._getSmoothUnitPos(a);
          const radPx = (a.visionRad || 38) * sx;
          const cx = sp.x * sx;
          const cy = fh - sp.y * sy;
          fctx.drawImage(stamp, cx - radPx, cy - radPx, radPx * 2, radPx * 2);
        }
      }
      fctx.globalCompositeOperation = "source-over";
    }

    _buildTier1Clusters() {
      const clusters = [];
      for (const sq of this.squads) {
        const visited = new Uint8Array(sq.units.length);
        for (let i = 0; i < sq.units.length; i++) {
          if (visited[i]) continue;
          visited[i] = 1;
          const group = [sq.units[i]];
          const p0 = this._getSmoothUnitPos(sq.units[i]);
          for (let j = i + 1; j < sq.units.length; j++) {
            if (visited[j]) continue;
            const pj = this._getSmoothUnitPos(sq.units[j]);
            if (Math.hypot(pj.x - p0.x, pj.y - p0.y) <= 72) {
              visited[j] = 1;
              group.push(sq.units[j]);
            }
          }
          const cx = group.reduce((s, u) => s + this._getSmoothUnitPos(u).x, 0) / group.length;
          const cy = group.reduce((s, u) => s + this._getSmoothUnitPos(u).y, 0) / group.length;
          const hp = Math.round(group.reduce((s, u) => s + u.health, 0) / group.length);
          const inCombat = group.some((u) => u.recentlyFired);
          const orderUnit = group.find((u) => u.order);
          const sel = group.some((u) => this.selectedUnitIds.has(u.botUnitId));
          clusters.push({
            squad: sq,
            units: group,
            unitIds: group.map((u) => u.botUnitId),
            cx,
            cy,
            hp,
            inCombat,
            orderTarget: orderUnit?.order ? { x: orderUnit.order.x, y: orderUnit.order.y, stance: orderUnit.order.stance } : null,
            selected: sel,
            leadId: group[0]?.id || 0,
          });
        }
      }
      return clusters;
    }

    _renderMain(now) {
      const ctx = this.ctx;
      if (!ctx) return;
      const w = this.canvas.clientWidth;
      const h = this.canvas.clientHeight;
      this._renderedBanners = [];
      this._renderedAnchors = [];

      const isOverlayOnly = this._isLiveCamActive();
      if (isOverlayOnly) {
        // Tier 3: transparent tactical overlay directly over 60fps Survev WebGL canvas!
        ctx.clearRect(0, 0, w, h);
      } else {
        ctx.fillStyle = "#08121e";
        ctx.fillRect(0, 0, w, h);
        const tl = this.worldToScreen(0, this.mapH);
        const br = this.worldToScreen(this.mapW, 0);
        ctx.drawImage(this.terrainCanvas, tl.x, tl.y, br.x - tl.x, br.y - tl.y);
        if (!this.viewOnly) {
          this._renderFogCanvas(now, 66);
          ctx.drawImage(this.fogCanvas, tl.x, tl.y, br.x - tl.x, br.y - tl.y);
        }
      }

      const v = this.view;
      if (!v) return;

      // Deployment Zone highlight (map modes)
      if (!isOverlayOnly && v.phase === "deployment" && v.deploymentZone) {
        const z = v.deploymentZone;
        ctx.save();
        const pulse = 0.16 + Math.sin(now / 380) * 0.05;
        ctx.fillStyle = `rgba(250, 227, 156, ${pulse})`;
        ctx.strokeStyle = "#fae39c";
        ctx.lineWidth = 2.4;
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

      // Smokes, Airdrops & Gas (map modes only)
      if (!isOverlayOnly) {
        for (const sm of v.smokes || []) {
          const p = this.worldToScreen(sm.pos.x, sm.pos.y);
          ctx.beginPath();
          ctx.arc(p.x, p.y, sm.rad * this.cam.zoom, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(210, 220, 230, 0.34)";
          ctx.fill();
        }
        for (const ad of v.airdrops || []) {
          const p = this.worldToScreen(ad.pos.x, ad.pos.y);
          ctx.fillStyle = ad.landed ? "#f59e0b" : "#38bdf8";
          ctx.fillRect(p.x - 6, p.y - 6, 12, 12);
        }
        if (v.gas && v.gas.mode > 0) {
          const gc = this.worldToScreen(v.gas.currentPos.x, v.gas.currentPos.y);
          const gr = v.gas.currentRad * this.cam.zoom;
          ctx.save();
          ctx.beginPath();
          ctx.rect(0, 0, w, h);
          ctx.arc(gc.x, gc.y, Math.max(1, gr), 0, Math.PI * 2, true);
          ctx.fillStyle = "rgba(239, 68, 68, 0.22)";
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
      }

      // Decluttered, O(1)-batched Order Arrows & Lines
      const allies = v.allies || [];
      const orderGroups = new Map();
      const smallBatches = new Map(); // stance -> [{ p1, p2, r }]

      for (let i = 0; i < allies.length; i++) {
        const a = allies[i];
        if (!a.order) continue;
        const ord = a.order;
        const sp = this._getSmoothUnitPos(a);
        const dist = Math.hypot(ord.x - sp.x, ord.y - sp.y);
        // Hide arrived order lines immediately
        if (dist <= (ord.radius || 10) + 1.5) continue;

        const isMine = a.commanderId === this.myId;
        const isSel = isMine && this.selectedUnitIds.has(a.botUnitId);
        if (isOverlayOnly) {
          // Tier 3 Live Spectate: only show the currently spectated bot's line (or 1 group arrow below)
          if (a.id !== this.liveCam.activePlayerId && !isSel) continue;
          if (a.id === this.liveCam.activePlayerId) {
            const p1 = this.worldToScreen(sp.x, sp.y);
            const p2 = this.worldToScreen(ord.x, ord.y);
            const st = ord.stance || "attack_move";
            if (!smallBatches.has(st)) smallBatches.set(st, []);
            smallBatches.get(st).push({ p1, p2, r: st === "hold" ? 6 : 4 });
            continue;
          }
        } else if (!isSel && this.cam.zoom < TIER1_MAX_ZOOM) {
          continue;
        }

        const gKey = `${ord.orderId || 0}_${ord.stance || "attack_move"}_${isMine ? "m" : "t"}`;
        let grp = orderGroups.get(gKey);
        if (!grp) {
          grp = { stance: ord.stance || "attack_move", isMine, isSel, count: 0, sx: 0, sy: 0, tx: 0, ty: 0, items: [] };
          orderGroups.set(gKey, grp);
        }
        grp.count++;
        grp.sx += sp.x; grp.sy += sp.y;
        grp.tx += ord.x; grp.ty += ord.y;
        if (isSel) grp.isSel = true;
        if (grp.count <= 5) grp.items.push({ sp, ord });
      }

      // Draw aggregated Squad Arrows for large orders (>5 units) and batched thin lines for small groups
      for (const grp of orderGroups.values()) {
        if (grp.count > 5 || isOverlayOnly) {
          const cx1 = grp.sx / grp.count;
          const cy1 = grp.sy / grp.count;
          const cx2 = grp.tx / grp.count;
          const cy2 = grp.ty / grp.count;
          const p1 = this.worldToScreen(cx1, cy1);
          const p2 = this.worldToScreen(cx2, cy2);
          const col = STANCE_COLORS[grp.stance] || "#fae39c";
          const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
          const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
          if (len > 14) {
            ctx.save();
            ctx.globalAlpha = grp.isSel ? 0.88 : (grp.isMine ? 0.52 : 0.3);
            ctx.strokeStyle = col;
            ctx.fillStyle = col;
            ctx.lineWidth = grp.isSel ? 3.2 : 2.0;
            ctx.setLineDash([8, 6]);
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.stroke();
            ctx.setLineDash([]);
            // Arrowhead
            ctx.beginPath();
            ctx.moveTo(p2.x, p2.y);
            ctx.lineTo(p2.x - Math.cos(ang - 0.45) * 11, p2.y - Math.sin(ang - 0.45) * 11);
            ctx.lineTo(p2.x - Math.cos(ang + 0.45) * 11, p2.y - Math.sin(ang + 0.45) * 11);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
          }
        } else {
          const st = grp.stance;
          if (!smallBatches.has(st)) smallBatches.set(st, []);
          const arr = smallBatches.get(st);
          for (const it of grp.items) {
            arr.push({
              p1: this.worldToScreen(it.sp.x, it.sp.y),
              p2: this.worldToScreen(it.ord.x, it.ord.y),
              r: st === "hold" ? 5.5 : 3.2,
            });
          }
        }
      }

      if (smallBatches.size > 0) {
        ctx.save();
        ctx.setLineDash([6, 5]);
        ctx.lineWidth = 1.6;
        ctx.globalAlpha = 0.72;
        for (const [st, items] of smallBatches.entries()) {
          const col = STANCE_COLORS[st] || "#fae39c";
          ctx.strokeStyle = col;
          ctx.fillStyle = col;
          ctx.beginPath();
          for (let i = 0; i < items.length; i++) {
            ctx.moveTo(items[i].p1.x, items[i].p1.y);
            ctx.lineTo(items[i].p2.x, items[i].p2.y);
          }
          ctx.stroke();
          ctx.beginPath();
          for (let i = 0; i < items.length; i++) {
            ctx.moveTo(items[i].p2.x + items[i].r, items[i].p2.y);
            ctx.arc(items[i].p2.x, items[i].p2.y, items[i].r, 0, Math.PI * 2);
          }
          ctx.fill();
        }
        ctx.restore();
      }

      // Combat hotspots pulsing beacons (Tier 1 & 2)
      if (!isOverlayOnly) {
        this.hotspots = this.hotspots.filter((ht) => now - ht.bornAt < ht.ttl);
        for (const ht of this.hotspots) {
          const t = (now - ht.bornAt) / ht.ttl;
          const p = this.worldToScreen(ht.x, ht.y);
          const pulse = ((now / 450) % 1);
          ctx.save();
          ctx.globalAlpha = (1 - t) * (1 - pulse) * 0.72;
          ctx.strokeStyle = "#ef4444";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 12 + pulse * 36, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }

      // Allied units rendering (Tier 3 transparent rings vs Tier 2 mini soldiers vs Tier 1 dots + banners)
      const myFactionColor = FACTION_COLORS[(v.factionId - 1) % FACTION_COLORS.length] || "#3b82f6";
      const showSoldiers = isOverlayOnly || this.cam.zoom >= TIER1_MAX_ZOOM - 0.1;

      for (const a of allies) {
        const sp = this._getSmoothUnitPos(a);
        const p = this.worldToScreen(sp.x, sp.y);
        if (p.x < -60 || p.x > w + 60 || p.y < -60 || p.y > h + 60) continue;

        const isMine = !this.viewOnly && a.commanderId === this.myId;
        const isSel = isMine && this.selectedUnitIds.has(a.botUnitId);
        const isHover = this.hoverBot && this.hoverBot.id === a.id;
        const isDetent = this.detentBot && this.detentBot.id === a.id;
        const sqColor = this.viewOnly
          ? this._getFactionColor(a.teamId || 1)
          : (isMine ? this._getSquadColor(baseBotLabel(a)) : myFactionColor);

        if (isOverlayOnly && !this.viewOnly) {
          // Draw crisp tactical selection/tag rings around real WebGL players (skip in play mode unless hovered)
          if (this.viewMode === "play") continue;
          const ringR = Math.max(18, this.liveCam.z * 1.35);
          if (isSel || isHover) {
            ctx.beginPath();
            ctx.arc(p.x, p.y, ringR, 0, Math.PI * 2);
            ctx.strokeStyle = isSel ? "#fae39c" : "#4ef2e4";
            ctx.lineWidth = isSel ? 2.8 : 1.8;
            ctx.stroke();
          }
          if (isMine && (isSel || isHover || a.id === this.liveCam.activePlayerId)) {
            ctx.font = "800 10px 'Segoe UI', sans-serif";
            ctx.textAlign = "center";
            ctx.fillStyle = "rgba(0,0,0,0.65)";
            ctx.fillText(a.botLabel || a.name, p.x + 1, p.y - ringR - 5);
            ctx.fillStyle = isSel ? "#fae39c" : "#4ef2e4";
            ctx.fillText(a.botLabel || a.name, p.x, p.y - ringR - 6);
          }
          continue;
        }
        // Highlight War General ally with a golden crown halo on Tactical Map!
        if (!isOverlayOnly && a.isWarGeneral) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(12, 7.5 * Math.sqrt(this.cam.zoom)), 0, Math.PI * 2);
          ctx.strokeStyle = "#fae39c";
          ctx.lineWidth = 2.6;
          ctx.stroke();
          ctx.font = "900 12px 'Segoe UI', sans-serif";
          ctx.textAlign = "center";
          ctx.fillStyle = "#fae39c";
          ctx.fillText("👑", p.x, p.y - Math.max(12, 7.5 * Math.sqrt(this.cam.zoom)) - 3);
        }

        const baseR = showSoldiers ? Math.max(6.2, Math.min(13.5, 4.6 * Math.sqrt(this.cam.zoom))) : Math.max(3.8, 4.2 * Math.sqrt(this.cam.zoom));

        // Scope radar ring for 4x+
        if (scopeIsOp(a.scope) && (showSoldiers || isSel)) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, baseR + 6 + Math.sin(now / 260) * 1.8, 0, Math.PI * 2);
          ctx.strokeStyle = "rgba(78, 242, 228, 0.35)";
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        // Hover / Selection / Detent halos
        if (isHover || isDetent) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, baseR + (isDetent ? 9 : 6), 0, Math.PI * 2);
          ctx.strokeStyle = isDetent ? "#4ef2e4" : "rgba(255,255,255,0.65)";
          ctx.lineWidth = isDetent ? 2.4 : 1.6;
          ctx.stroke();
        }
        if (isSel) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, baseR + 3.5, 0, Math.PI * 2);
          ctx.strokeStyle = "#fae39c";
          ctx.lineWidth = this.selectedUnitIds.size > 10 ? 1.6 : 2.3;
          ctx.stroke();
        }

        if (showSoldiers) {
          // Top-down mini soldier body + weapon barrel + hands + muzzle flash
          const ang = Math.atan2(-sp.dy, sp.dx);
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(ang);

          const wp = weaponProfile(a.weapon);
          if (wp.len > 0) {
            // Gun barrel
            ctx.fillStyle = "#111827";
            ctx.fillRect(baseR * 0.25, -wp.width * 0.5 - 0.8, wp.len + 1.5, wp.width + 1.6);
            ctx.fillStyle = wp.color;
            ctx.fillRect(baseR * 0.25, -wp.width * 0.5, wp.len, wp.width);
            if (a.recentlyFired) {
              ctx.beginPath();
              ctx.moveTo(baseR * 0.25 + wp.len, 0);
              ctx.lineTo(baseR * 0.25 + wp.len + 9, -4.5);
              ctx.lineTo(baseR * 0.25 + wp.len + 9, 4.5);
              ctx.closePath();
              ctx.fillStyle = "rgba(253, 224, 71, 0.92)";
              ctx.fill();
            }
          }

          // Hands
          ctx.fillStyle = "#f2c6a0";
          ctx.beginPath(); ctx.arc(baseR * 0.72, -baseR * 0.42, baseR * 0.28, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.arc(baseR * 0.72, baseR * 0.42, baseR * 0.28, 0, Math.PI * 2); ctx.fill();

          // Torso
          ctx.beginPath();
          ctx.arc(0, 0, baseR, 0, Math.PI * 2);
          ctx.fillStyle = a.downed ? "#f59e0b" : sqColor;
          ctx.fill();
          ctx.strokeStyle = isSel ? "#fff" : "#070d16";
          ctx.lineWidth = 1.6;
          ctx.stroke();
          ctx.restore();
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, baseR, 0, Math.PI * 2);
          ctx.fillStyle = a.downed ? "#f59e0b" : sqColor;
          ctx.globalAlpha = 0.85;
          ctx.fill();
          ctx.globalAlpha = 1;
        }

        // HP bar when zoomed or injured
        if (showSoldiers || a.health < 99) {
          const bw = 20;
          ctx.fillStyle = "rgba(0,0,0,0.72)";
          ctx.fillRect(p.x - bw * 0.5, p.y - baseR - 7, bw, 3.2);
          ctx.fillStyle = a.downed ? "#f59e0b" : "#10b981";
          ctx.fillRect(p.x - bw * 0.5, p.y - baseR - 7, bw * Math.max(0, Math.min(1, a.health / 100)), 3.2);
        }

        const sLbl = scopeShortLabel(a.scope);
        if (scopeIsOp(a.scope) && showSoldiers) {
          ctx.font = "900 9px 'Segoe UI', sans-serif";
          ctx.textAlign = "center";
          ctx.fillStyle = "#4ef2e4";
          ctx.fillText(sLbl, p.x, p.y + baseR + 10);
        }
      }

      // Visible Enemies
      for (const e of v.visibleEnemies || []) {
        const sp = this._getSmoothEnemyPos(e);
        const p = this.worldToScreen(sp.x, sp.y);
        if (p.x < -50 || p.x > w + 50 || p.y < -50 || p.y > h + 50) continue;
        const r = isOverlayOnly ? Math.max(14, this.liveCam.z * 1.15) : Math.max(5, Math.min(12, 5.2 * Math.sqrt(this.cam.zoom)));

        if (isOverlayOnly) {
          if (this.viewMode === "play") continue;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.strokeStyle = "#ef4444";
          ctx.lineWidth = 2.2;
          ctx.stroke();
          continue;
        }
        if (e.isWarGeneral) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 6, 0, Math.PI * 2);
          ctx.strokeStyle = "#ef4444";
          ctx.lineWidth = 2.4;
          ctx.stroke();
          ctx.font = "900 11px 'Segoe UI', sans-serif";
          ctx.textAlign = "center";
          ctx.fillStyle = "#fca5a5";
          ctx.fillText("👑", p.x, p.y - r - 6);
        }
        if (e.recentlyFired) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 5 + Math.sin(now / 70) * 3, 0, Math.PI * 2);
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
      }

      // Tier 1: RoK Squad Cluster Banners (fade smoothly between 1.15x and 1.35x)
      if (!isOverlayOnly && this.cam.zoom < 1.36) {
        const bannerAlpha = this.cam.zoom <= 1.15 ? 1 : (1.36 - this.cam.zoom) / 0.21;
        const clusters = this._buildTier1Clusters();
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, bannerAlpha));
        for (const cl of clusters) {
          const p = this.worldToScreen(cl.cx, cl.cy);
          const bw = 92;
          const bh = 32;
          const bx = p.x - bw * 0.5;
          const by = p.y - bh - 12;

          if (cl.orderTarget) {
            const tp = this.worldToScreen(cl.orderTarget.x, cl.orderTarget.y);
            ctx.save();
            ctx.setLineDash([6, 6]);
            ctx.strokeStyle = STANCE_COLORS[cl.orderTarget.stance] || "#fae39c";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(tp.x, tp.y);
            ctx.stroke();
            ctx.restore();
          }

          // Floating plate (borderless sculpted!)
          ctx.fillStyle = cl.selected ? "rgba(42, 48, 66, 0.96)" : "rgba(10, 18, 32, 0.92)";
          ctx.beginPath();
          ctx.roundRect(bx, by, bw, bh, 8);
          ctx.fill();
          ctx.fillStyle = cl.selected ? "#fae39c" : cl.squad.color;
          ctx.fillRect(bx, by + bh - 3, bw, 3);

          // HP bar inside banner
          ctx.fillStyle = "rgba(0,0,0,0.6)";
          ctx.fillRect(bx + 7, by + bh - 8, bw - 14, 3);
          ctx.fillStyle = "#10b981";
          ctx.fillRect(bx + 7, by + bh - 8, (bw - 14) * Math.max(0, Math.min(1, cl.hp / 100)), 3);

          ctx.font = "900 11px 'Segoe UI', sans-serif";
          ctx.textAlign = "center";
          ctx.fillStyle = "#f8fafc";
          ctx.fillText(`${cl.inCombat ? "🔥 " : ""}${cl.squad.label} · ${cl.units.length}`, p.x, by + 16);

          this._renderedBanners.push({ sx: p.x, sy: by + bh * 0.5, w: bw, h: bh, squad: cl.squad, unitIds: cl.unitIds, leadId: cl.leadId });
        }
        ctx.restore();
      }

      // Deployment Squad Anchor Handles (drag whole squad keeping formation!)
      if (!isOverlayOnly && v.phase === "deployment") {
        for (const sq of this.squads) {
          const p = this.worldToScreen(sq.centroid.x, sq.centroid.y);
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(Math.PI * 0.25);
          ctx.fillStyle = sq.selected ? "#fae39c" : sq.color;
          ctx.globalAlpha = 0.92;
          ctx.fillRect(-9, -9, 18, 18);
          ctx.restore();
          ctx.font = "900 9px 'Segoe UI', sans-serif";
          ctx.textAlign = "center";
          ctx.fillStyle = "#0b1220";
          ctx.fillText("✥", p.x, p.y + 3);
          this._renderedAnchors.push({ sx: p.x, sy: p.y, squad: sq, unitIds: sq.unitIds, cx: sq.centroid.x, cy: sq.centroid.y });
        }
      }

      // Live Formation Line-Drag Ghost Preview
      if (this.dragMode === "formation" && this.selectedUnitIds.size > 0) {
        const distPx = Math.hypot(this.dragCur.x - this.dragStart.x, this.dragCur.y - this.dragStart.y);
        if (distPx > 22) {
          const positions = this._computeLineFormationPositions(this.dragWorldStart, this.dragWorldCur, this.selectedUnitIds.size, this.deploySpacing);
          const s1 = this.worldToScreen(this.dragWorldStart.x, this.dragWorldStart.y);
          const s2 = this.worldToScreen(this.dragWorldCur.x, this.dragWorldCur.y);
          ctx.save();
          ctx.strokeStyle = "rgba(78, 242, 228, 0.85)";
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.beginPath(); ctx.moveTo(s1.x, s1.y); ctx.lineTo(s2.x, s2.y); ctx.stroke();
          ctx.setLineDash([]);
          for (const gp of positions) {
            const p = this.worldToScreen(gp.x, gp.y);
            ctx.beginPath();
            ctx.arc(p.x, p.y, 5.5, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(250, 227, 156, 0.72)";
            ctx.fill();
            ctx.strokeStyle = "#0b1220";
            ctx.lineWidth = 1.2;
            ctx.stroke();
          }
          if (positions._facing) {
            const f = positions._facing;
            const fm = this.worldToScreen(f.midX, f.midY);
            const ft = this.worldToScreen(f.midX + f.nx * 18, f.midY + f.ny * 18);
            ctx.strokeStyle = "#fae39c";
            ctx.lineWidth = 2.6;
            ctx.beginPath(); ctx.moveTo(fm.x, fm.y); ctx.lineTo(ft.x, ft.y); ctx.stroke();
          }
          ctx.restore();
        }
      }

      // Live Anchor Drag Ghost Preview
      if (this.dragMode === "anchor" && this.anchorDragSquad) {
        const dx = this.dragWorldCur.x - this.dragWorldStart.x;
        const dy = this.dragWorldCur.y - this.dragWorldStart.y;
        ctx.save();
        for (const p0 of this.anchorDragSquad.startPosMap.values()) {
          const p = this.worldToScreen(p0.x + dx, p0.y + dy);
          ctx.beginPath();
          ctx.arc(p.x, p.y, 5.5, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(250, 227, 156, 0.65)";
          ctx.fill();
        }
        ctx.restore();
      }

      // Live Paint Brush Preview
      if (this.dragMode === "brush" && this.brushPoints.length > 0) {
        const preview = this._sampleBrushPositions(this.brushPoints, this.selectedUnitIds.size);
        ctx.save();
        ctx.strokeStyle = "rgba(78, 242, 228, 0.75)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        this.brushPoints.forEach((pt, idx) => {
          const p = this.worldToScreen(pt.x, pt.y);
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.stroke();
        for (const gp of preview) {
          const p = this.worldToScreen(gp.x, gp.y);
          ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = "#fae39c"; ctx.fill();
        }
        ctx.restore();
      }

      // Animated incoming rally beams (shows nearby bots converging on Live Spectate click!)
      this.rallyBeams = this.rallyBeams.filter((rb) => now - rb.bornAt < rb.ttl);
      if (this.rallyBeams.length > 0) {
        ctx.save();
        ctx.setLineDash([7, 6]);
        ctx.lineWidth = 2.4;
        for (const rb of this.rallyBeams) {
          const t = (now - rb.bornAt) / rb.ttl;
          const p1 = this.worldToScreen(rb.fromX, rb.fromY);
          const p2 = this.worldToScreen(rb.toX, rb.toY);
          ctx.globalAlpha = (1 - t) * 0.85;
          ctx.strokeStyle = rb.color || "#4ef2e4";
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Ripples & Team Pings
      this.ripples = this.ripples.filter((rp) => now - rp.bornAt < rp.ttl);
      for (const rp of this.ripples) {
        const t = (now - rp.bornAt) / rp.ttl;
        const p = this.worldToScreen(rp.x, rp.y);
        ctx.save();
        ctx.globalAlpha = 1 - t;
        ctx.strokeStyle = rp.color;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 5 + t * (rp.maxR || 28), 0, Math.PI * 2);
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

      // Hover Bot Tooltip (Tier 2 & 3)
      if (this.hoverBot && !this.dragMode && (showSoldiers || isOverlayOnly)) {
        const hb = this.hoverBot;
        const hp = this._getSmoothUnitPos(hb);
        const sp = this.worldToScreen(hp.x, hp.y);
        const tx = Math.min(w - 190, sp.x + 18);
        const ty = Math.max(70, sp.y - 48);
        const wp = weaponProfile(hb.weapon).short;
        const sc = scopeShortLabel(hb.scope);
        ctx.save();
        ctx.fillStyle = "rgba(8, 14, 26, 0.92)";
        ctx.beginPath(); ctx.roundRect(tx, ty, 174, 46, 8); ctx.fill();
        ctx.font = "900 11px 'Segoe UI', sans-serif";
        ctx.textAlign = "left";
        ctx.fillStyle = "#fae39c";
        ctx.fillText(`${hb.botLabel || hb.name} · ${Math.round(hb.health)} HP`, tx + 9, ty + 16);
        ctx.font = "700 10px 'Segoe UI', sans-serif";
        ctx.fillStyle = "#cbd5e1";
        const specHint = this.isWarGeneralMode ? "" : " · Đúp chuột soi";
        ctx.fillText(`${wp}${sc ? ` · ${sc}` : ""}${specHint}`, tx + 9, ty + 33);
        ctx.restore();
      }

      // Marquee selection box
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

      // Radial Wheel drag vector indicator
      if (this.radial.open && this.radial.hoverDir) {
        const rect = this.canvas.getBoundingClientRect();
        const cx = Math.max(130, Math.min(window.innerWidth - 130, this.radial.screenX)) - rect.left;
        const cy = Math.max(130, Math.min(window.innerHeight - 130, this.radial.screenY)) - rect.top;
        ctx.save();
        ctx.strokeStyle = this.radial.mode === "order" ? "#fae39c" : "#4ef2e4";
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(this.pointerScreen.x, this.pointerScreen.y);
        ctx.stroke();
        ctx.restore();
      }
    }

    _renderMinimap(now = performance.now()) {
      if (!this.mctx || !this.minimap) return;
      if (now - this._lastMinimapTs < 66) return;
      this._lastMinimapTs = now;

      if (!this.viewOnly && this._isLiveCamActive()) {
        this._renderFogCanvas(now, 166);
      }
      const mw = this.minimap.width;
      const mh = this.minimap.height;
      const ctx = this.mctx;
      ctx.drawImage(this._minimapTerrainCanvas || this.terrainCanvas, 0, 0, mw, mh);
      if (!this.viewOnly) {
        ctx.drawImage(this.fogCanvas, 0, 0, mw, mh);
      }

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
        const sp = this._getSmoothUnitPos(a);
        const mx = sp.x * sx;
        const my = mh - sp.y * sy;
        if (a.isWarGeneral) {
          ctx.save();
          ctx.translate(mx, my);
          ctx.rotate(Math.PI * 0.25);
          ctx.fillStyle = "#fae39c";
          ctx.strokeStyle = "#0b1220";
          ctx.lineWidth = 1.2;
          ctx.fillRect(-3.2, -3.2, 6.4, 6.4);
          ctx.strokeRect(-3.2, -3.2, 6.4, 6.4);
          ctx.restore();
        } else {
          ctx.fillStyle = this.viewOnly
            ? this._getFactionColor(a.teamId || 1)
            : (a.commanderId === this.myId ? this._getSquadColor(baseBotLabel(a)) : "#3b82f6");
          ctx.fillRect(mx - 1.5, my - 1.5, 3, 3);
        }
      }
      for (const e of v.visibleEnemies || []) {
        const sp = this._getSmoothEnemyPos(e);
        ctx.fillStyle = "#ef4444";
        ctx.fillRect(sp.x * sx - 2, mh - sp.y * sy - 2, 4, 4);
      }

      const tl = this.screenToWorld(0, 0);
      const br = this.screenToWorld(this.canvas.clientWidth, this.canvas.clientHeight);
      ctx.strokeStyle = this.viewMode === "spectate" ? "#4ef2e4" : "#fae39c";
      ctx.lineWidth = 1.4;
      ctx.strokeRect(tl.x * sx, mh - tl.y * sy, (br.x - tl.x) * sx, (tl.y - br.y) * sy);
    }
  }

  window.CommanderMap = new CommanderMapController();
})();
