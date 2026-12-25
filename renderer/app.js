const api = window.botBattleAPI;
const sfx = window.GameAudio;

const MAX_ROOM_BOTS = 120;
const RANKED_TEAM_BOTS = 60;
const FACTION_COLORS = ["#ef4444", "#3b82f6", "#f59e0b", "#a855f7", "#10b981"];
const FALLBACK_BOT_COLORS = ["#c89b3c", "#0ac8b9", "#ef4444", "#3b82f6", "#a855f7", "#10b981"];
const MAP_BACKDROPS = {
  home: "assets/bg/faction.webp",
  faction: "assets/bg/faction.webp",
  main: "assets/bg/main.webp",
  woods: "assets/bg/main_spring.webp",
  desert: "assets/bg/desert.webp",
  savannah: "assets/bg/cobalt.webp",
  snow: "assets/bg/snow.webp",
};
const MAP_LABELS = {
  main: "ĐỒNG CỎ",
  woods: "RỪNG XUÂN",
  desert: "SA MẠC",
  savannah: "COBALT",
};
const MAP_SIZE_LABELS = {
  default: "MẶC ĐỊNH",
  large: "LARGE",
};
const PRESET_AVATARS = [
  { key: "crest_gold", img: "assets/img/icon_app.png" },
  { key: "crest_crown", img: "assets/img/crown.svg" },
  { key: "crest_cross", img: "assets/img/crosshair.svg" },
  { key: "crest_chicken", img: "assets/img/chicken.svg" },
];

const state = {
  screen: "home",
  returnScreen: "home",
  settings: {
    serverUrl: "http://127.0.0.1:8000",
    spectateBaseUrl: "http://127.0.0.1:3000",
    commanderName: "Chỉ huy",
    commanderId: "",
    avatar: "crest_gold",
    avatarFrame: "gold",
    bio: "Chỉ huy Chiến trường Survev",
    favoriteBotIds: [],
    friends: [],
    stats: { matches: 0, wins: 0 },
    graphics: { quality: "high", particles: true, parallax: true, transitions: true, glassBlur: true, lobbyBg: "faction" },
    botRuntime: { defaultTickHz: 25, defaultTouchMove: false, nodeMaxRamMb: 256, launchStaggerMs: 120 },
    presets: [],
    activePresetId: "p1",
  },
  bots: [],
  onlineCommanders: [],
  serverOnline: false,
  presenceWs: null,
  party: null,
  room: null,
  friendsTab: "friends",
  queueMode: "ranked_commander",
  createFactionCount: 2,
  createMap: "main",
  createMapSize: "large",
  createBattleMode: "normal",
  pickerMode: "custom",
  pickerCounts: {},
  pickerMaxAllowed: 60,
  pickerReopenAfterAdd: false,
  editingBotId: null,
  editingBotColor: "#c89b3c",
  deletingBotId: null,
  editingPresetId: "p1",
  draftPresets: [],
  studioMoveMode: "wasd",
  pendingInvite: null,
  localBotStatus: { running: 0, total: 0, failed: 0 },
  lastManifestTemplate: "",
  activeBgLayer: "a",
  currentBgUrl: "assets/bg/faction.webp",
  queueTimerId: null,
  profileFrame: "gold",
};

const PROBE_ORDER = ["struct", "probe", "handshake", "token", "input"];

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function toast(msg, kind = "") {
  if (kind === "err") sfx.play("error");
  else if (kind === "ok") sfx.play("botAdded");
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $("toast-container").appendChild(el);
  setTimeout(() => el.remove(), 3600);
}

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function botDisplayName(bot) {
  return (bot?.config?.displayName || "").trim() || bot?.name || "Bot";
}

function botColor(bot, fallbackIdx = 0) {
  return bot?.config?.color || FALLBACK_BOT_COLORS[fallbackIdx % FALLBACK_BOT_COLORS.length];
}

function renderAvatarHtml(avatar, name) {
  if (avatar && String(avatar).startsWith("data:image/")) {
    return `<img src="${escapeHtml(avatar)}" alt="AVT" />`;
  }
  const preset = PRESET_AVATARS.find((p) => p.key === avatar);
  if (preset && avatar !== "crest_gold") {
    return `<img src="${preset.img}" alt="AVT" style="padding:18%;object-fit:contain;" />`;
  }
  return escapeHtml((name || "C").charAt(0).toUpperCase());
}

function wsUrlFromApi(apiUrl) {
  return String(apiUrl || "http://127.0.0.1:8000").replace(/\/+$/, "").replace(/^http/i, "ws") + "/api/botbattle/ws";
}

function maxBotsForFactions(fc) {
  return Math.floor(MAX_ROOM_BOTS / Math.max(2, Math.min(5, fc)));
}

/* ============================================================
   LIVING BACKGROUND, GRAPHICS & PARTICLES
   ============================================================ */
function setBackdrop(key) {
  const url = MAP_BACKDROPS[key] || MAP_BACKDROPS.faction;
  if (url === state.currentBgUrl) return;
  state.currentBgUrl = url;
  const nextKey = state.activeBgLayer === "a" ? "b" : "a";
  const curEl = $(`bg-layer-${state.activeBgLayer}`);
  const nextEl = $(`bg-layer-${nextKey}`);
  nextEl.style.backgroundImage = `url('${url}')`;
  nextEl.classList.add("active");
  curEl.classList.remove("active");
  state.activeBgLayer = nextKey;
}

function applyGraphicsSettings() {
  const g = state.settings.graphics || {};
  document.body.classList.toggle("no-blur", g.glassBlur === false);
  $("fx-canvas").style.display = g.particles === false ? "none" : "block";
  if (["home", "ranked", "casual-modes", "armory", "profile", "bot-studio"].includes(state.screen)) {
    setBackdrop(g.lobbyBg || "faction");
  }
}

function playSceneWipe() {
  if (state.settings.graphics?.transitions === false) return;
  const wipe = $("scene-wipe");
  wipe.classList.remove("playing");
  void wipe.offsetWidth;
  wipe.classList.add("playing");
  sfx.play("whoosh");
}

function navigateTo(target, { wipe = true } = {}) {
  if (target === state.screen) return;
  if (wipe) playSceneWipe();
  state.screen = target;
  document.querySelectorAll(".screen").forEach((el) => {
    el.classList.toggle("active", el.id === `screen-${target}`);
  });

  if (target === "home") {
    setBackdrop(state.settings.graphics?.lobbyBg || "faction");
    checkServerHealth();
  } else if (target === "casual-modes") {
    setBackdrop(state.settings.graphics?.lobbyBg || "faction");
  } else if (target === "custom") {
    setBackdrop(state.createMap);
    renderCustomShield();
  } else if (target === "ranked") {
    setBackdrop(state.settings.graphics?.lobbyBg || "faction");
    ensurePartyConnection();
    renderRankedScreen();
  } else if (target === "room" && state.room) {
    setBackdrop(state.room.mapName);
  } else if (target === "profile") {
    renderProfileScreen();
  } else if (target === "armory") {
    renderArmory();
  } else if (target === "bot-studio") {
    setBackdrop(state.settings.graphics?.lobbyBg || "faction");
    renderBotStudio();
  }
  if (target !== "commander-battle" && window.CommanderMap) {
    window.CommanderMap.close();
  }
}

function initParallaxAndParticles() {
  const stage = $("bg-stage");
  window.addEventListener("pointermove", (e) => {
    if (state.settings.graphics?.parallax === false) {
      stage.style.setProperty("--px", "0px");
      stage.style.setProperty("--py", "0px");
      return;
    }
    const nx = (e.clientX / window.innerWidth - 0.5) * -16;
    const ny = (e.clientY / window.innerHeight - 0.5) * -10;
    stage.style.setProperty("--px", `${nx.toFixed(1)}px`);
    stage.style.setProperty("--py", `${ny.toFixed(1)}px`);
  }, { passive: true });

  const canvas = $("fx-canvas");
  const ctx = canvas.getContext("2d");
  let w = 0;
  let h = 0;
  const resize = () => {
    w = canvas.width = window.innerWidth;
    h = canvas.height = window.innerHeight;
  };
  resize();
  window.addEventListener("resize", resize);

  const particles = Array.from({ length: 42 }, () => ({
    x: Math.random() * w,
    y: Math.random() * h,
    r: 1.2 + Math.random() * 2.4,
    vx: -0.18 + Math.random() * 0.36,
    vy: -0.35 - Math.random() * 0.55,
    a: 0.2 + Math.random() * 0.55,
    gold: Math.random() > 0.32,
  }));

  let last = 0;
  function frame(ts) {
    if (state.settings.graphics?.particles !== false && ts - last >= 32) {
      last = ts;
      ctx.clearRect(0, 0, w, h);
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.y < -12) { p.y = h + 12; p.x = Math.random() * w; }
        if (p.x < -12) p.x = w + 12;
        if (p.x > w + 12) p.x = -12;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = p.gold ? `rgba(250, 227, 156, ${p.a})` : `rgba(78, 242, 228, ${p.a * 0.78})`;
        ctx.fill();
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

/* ============================================================
   MODALS, SETTINGS TABS & AUDIO SYNC
   ============================================================ */
function openModal(id) {
  sfx.play("click");
  $(id).classList.remove("hidden");
}

function closeModal(id) {
  sfx.play("click");
  $(id).classList.add("hidden");
}

function openSettingsTab(tabKey = "server") {
  document.querySelectorAll(".s-tab").forEach((b) => b.classList.toggle("active", b.dataset.stab === tabKey));
  document.querySelectorAll(".s-pane").forEach((p) => p.classList.toggle("active", p.id === `stab-${tabKey}`));
  openModal("settings-modal");
}

function syncAudioUI() {
  const st = sfx.getState();
  $("audio-eq").classList.toggle("muted", st.muted);
  document.querySelectorAll(".eq-sync").forEach((el) => el.classList.toggle("muted", st.muted));
  $("set-bgm-vol").value = String(Math.round(st.bgmVolume * 100));
  $("set-bgm-val").textContent = `${Math.round(st.bgmVolume * 100)}%`;
  $("set-sfx-vol").value = String(Math.round(st.sfxVolume * 100));
  $("set-sfx-val").textContent = `${Math.round(st.sfxVolume * 100)}%`;
  $("set-bgm-track").value = st.bgmTrack;
}

function updateProfileAndBadges() {
  const s = state.settings;
  const name = s.commanderName || "Chỉ huy";
  $("commander-name-top").textContent = name;
  $("commander-avatar").innerHTML = renderAvatarHtml(s.avatar, name);
  $("home-avt-frame").className = `avt-frame frame-${s.avatarFrame || "gold"}`;

  const wr = s.stats?.matches > 0 ? Math.round((s.stats.wins / s.stats.matches) * 100) : 0;
  $("home-winrate-mini").textContent = `${wr}% Win`;
  $("bot-count-pill").textContent = String(state.bots.length);
  $("home-bot-count").textContent = String(state.bots.length);
  $("battle-stat-bots").textContent = String(state.bots.length);

  const lamp = $("server-lamp");
  lamp.classList.toggle("online", state.serverOnline);
  $("server-lamp-text").textContent = state.serverOnline ? "Online" : "Offline";
}

/* ============================================================
   PRESENCE WEBSOCKET (Online, Friends, Ranked Party, Room)
   ============================================================ */
function sendWs(payload) {
  if (state.presenceWs && state.presenceWs.readyState === WebSocket.OPEN) {
    state.presenceWs.send(JSON.stringify(payload));
  }
}

function connectPresenceSocket() {
  if (!state.serverOnline) return;
  const targetUrl = wsUrlFromApi(state.settings.serverUrl);
  if (state.presenceWs) {
    if (
      state.presenceWsUrl === targetUrl
      && (state.presenceWs.readyState === WebSocket.OPEN || state.presenceWs.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    try { state.presenceWs.close(); } catch { /* ignore */ }
    state.presenceWs = null;
  }
  state.presenceWsUrl = targetUrl;
  const ws = new WebSocket(targetUrl);
  state.presenceWs = ws;

  ws.addEventListener("open", () => {
    sendIdentify();
    if (state.room && state.screen === "room") {
      sendWs({
        type: "join_room",
        roomCode: state.room.code,
        commanderId: state.settings.commanderId,
        commanderName: state.settings.commanderName,
        avatar: state.settings.avatar,
        frame: state.settings.avatarFrame,
      });
    }
    if (state.screen === "ranked") ensurePartyConnection();
  });

  ws.addEventListener("message", async (evt) => {
    let msg;
    try { msg = JSON.parse(evt.data); } catch { return; }

    switch (msg.type) {
      case "identified":
      case "presence_update":
        state.onlineCommanders = Array.isArray(msg.online) ? msg.online : [];
        if (state.screen === "ranked") renderRankedFriends();
        if (state.screen === "profile") renderProfileFriends();
        break;
      case "friend_request":
        showInviteBanner("Lời mời kết bạn", `Từ ${msg.from?.name || "Chỉ huy"}`, { kind: "friend", from: msg.from });
        break;
      case "friend_added":
        if (msg.friend) {
          await api.addFriend(msg.friend);
          await reloadRegistry();
          toast(`Đã kết bạn với ${msg.friend.name}!`, "ok");
        }
        break;
      case "party_invite": {
        const modeLbl = msg.queueMode === "casual_normal"
          ? "Normal Battle"
          : msg.queueMode === "casual_commander"
            ? "Đấu Thường Commander"
            : "Đấu Hạng Commander";
        showInviteBanner("Lời mời tổ đội", `Từ ${msg.from?.name || "Chỉ huy"} · ${modeLbl}`, {
          kind: "party",
          partyId: msg.partyId,
          queueMode: msg.queueMode || "ranked_commander",
          from: msg.from,
        });
        break;
      }
      case "party_state":
        state.party = msg.party;
        if (msg.party?.queueMode) state.queueMode = msg.party.queueMode;
        syncQueueTimer();
        if (state.screen === "ranked") renderRankedScreen();
        break;
      case "party_left":
        if (!msg.partyId || !state.party || state.party.id === msg.partyId) {
          state.party = null;
          syncQueueTimer();
          if (state.screen === "ranked") renderRankedScreen();
        }
        break;
      case "room_left":
        if (!msg.roomCode || !state.room || state.room.code === msg.roomCode) {
          state.room = null;
        }
        break;
      case "match_found": {
        sfx.play("start");
        state.room = msg.room;
        const isCmd = msg.battleMode === "commander" || msg.room?.battleMode === "commander";
        toast(
          isCmd
            ? "Đã tìm thấy đối thủ Commander! Đang vào pha dàn trận 2 phút..."
            : "Đã tìm thấy đối thủ! Đang vào chiến trường...",
          "ok",
        );
        navigateTo("commander-battle");
        const palette = {};
        for (const b of state.bots) {
          palette[botDisplayName(b)] = b.color || "#0ac8b9";
          if (b.name) palette[b.name] = b.color || "#0ac8b9";
        }
        window.CommanderMap?.openMatch({
          room: state.room,
          myId: state.settings.commanderId,
          gameId: msg.room?.match?.gameId || "",
          botsPalette: palette,
          viewOnly: !isCmd,
        });
        break;
      }
      case "room_state": {
        const prevMap = state.room?.mapName;
        state.room = msg.room;
        if (state.screen === "room" && msg.room.mapName !== prevMap) setBackdrop(msg.room.mapName);
        if (state.screen === "commander-battle" && window.CommanderMap) {
          window.CommanderMap.room = state.room;
        } else {
          renderRoom();
        }
        break;
      }
      case "chat":
        appendChatLine(`[${msg.from}]: ${msg.text}`);
        break;
      case "match_start": {
        sfx.play("start");
        const isCmd = msg.battleMode === "commander" || state.room?.battleMode === "commander";
        if (state.room) {
          navigateTo("commander-battle");
          const palette = {};
          for (const b of state.bots) {
            palette[botDisplayName(b)] = b.color || "#0ac8b9";
            if (b.name) palette[b.name] = b.color || "#0ac8b9";
          }
          window.CommanderMap?.openMatch({
            room: state.room,
            myId: state.settings.commanderId,
            gameId: msg.gameId || "",
            botsPalette: palette,
            viewOnly: !isCmd,
          });
        }
        appendChatLine(`Khai chiến! Đang phóng ${msg.tokens.length} bot cục bộ...`, true);
        if (msg.tokens?.length > 0) {
          const launchRes = await api.launchMatchBots({
            urls: msg.urls,
            tokens: msg.tokens,
            battleMode: isCmd ? "commander" : "normal",
          });
          if (!launchRes.ok && launchRes.errors?.length) toast(launchRes.errors[0], "err");
          else {
            sfx.play("spawn");
            toast(`Đã phóng ${launchRes.launched} bot vào chiến trường!`, "ok");
          }
        }
        break;
      }
      case "commander_view":
        if (window.CommanderMap) {
          window.CommanderMap.onCommanderView(msg);
        }
        break;
      case "commander_ping":
        if (window.CommanderMap) {
          window.CommanderMap.onPing(msg);
        }
        break;
      case "commander_order_local":
        if (msg.order && msg.botUnitIds?.length) {
          await api.sendCommanderOrder({ unitIds: msg.botUnitIds, order: msg.order });
        }
        break;
      case "live_update":
        if (state.room?.match) {
          Object.assign(state.room.match, {
            timeRunning: msg.timeRunning,
            aliveCount: msg.aliveCount,
            winningTeamId: msg.winningTeamId,
            factionStats: msg.factionStats || [],
            livingPlayers: msg.livingPlayers || [],
          });
          renderMatchOverlay();
        }
        break;
      case "match_over":
        sfx.play("victory");
        if (state.room) {
          const me = getMyCommander();
          const won = Boolean(me && me.factionId === msg.winningTeamId);
          await api.recordMatchResult({ won });
          await reloadRegistry();
          state.room.status = "finished";
          state.room.match = {
            ...(state.room.match || {}),
            over: true,
            winningTeamId: msg.winningTeamId,
            factionStats: msg.factionStats || [],
          };
          if (state.screen === "commander-battle" && window.CommanderMap) {
            window.CommanderMap.showVictory(state.room, msg.winningTeamId, msg.factionStats || []);
          } else {
            renderRoom();
            renderVictoryModal();
          }
        }
        break;
      case "kicked":
        toast("Bạn đã bị chủ phòng mời ra.", "err");
        state.room = null;
        navigateTo("home");
        break;
      case "error": {
        const errMap = {
          room_not_found: "Không tìm thấy phòng đấu.",
          host_only: "Chỉ chủ phòng mới thực hiện được thao tác này.",
          leader_only: "Chỉ đội trưởng mới bắt đầu tìm trận được.",
          faction_bot_cap_exceeded: `Vượt giới hạn bot của phe (tối đa ${msg.maxAllowed ?? 0}).`,
          need_at_least_two_factions_with_bots: "Cần ít nhất 2 phe có bot để bắt đầu.",
          commanders_not_ready: "Vẫn còn người chơi chưa Sẵn sàng.",
          members_not_ready: "Vẫn còn đồng đội chưa Sẵn sàng.",
          incomplete_bot_squad: "Hãy sắp xếp đủ số bot theo quota trước khi tìm trận.",
          party_full: "Tổ đội đã đủ 5 người.",
          match_in_progress: "Trận đấu đang diễn ra.",
        };
        toast(errMap[msg.error] || `Lỗi: ${msg.error}`, "err");
        break;
      }
    }
  });

  ws.addEventListener("close", () => {
    if (state.presenceWs === ws) {
      state.presenceWs = null;
      state.party = null;
      syncQueueTimer();
      if (state.screen === "ranked") renderRankedScreen();
    }
  });
}

function sendIdentify() {
  sendWs({
    type: "identify",
    commanderId: state.settings.commanderId,
    commanderName: state.settings.commanderName,
    avatar: state.settings.avatar,
    frame: state.settings.avatarFrame,
    friends: (state.settings.friends || []).map((f) => f.id),
  });
}

function showInviteBanner(title, sub, data) {
  sfx.play("join");
  state.pendingInvite = data;
  $("invite-title").textContent = title;
  $("invite-sub").textContent = sub;
  $("invite-banner").classList.remove("hidden");
}

/* ============================================================
   SERVER HEALTH CHECK
   ============================================================ */
async function checkServerHealth() {
  const res = await api.testServerHealth(state.settings.serverUrl);
  state.serverOnline = Boolean(res.ok);
  updateProfileAndBadges();
  if (!state.serverOnline) {
    $("home-ticker-text").textContent = "Chưa kết nối Server — Bấm biểu tượng mạng (🌐) góc phải để cấu hình URL.";
    return;
  }
  connectPresenceSocket();
  $("home-ticker-text").textContent = "Server trực tuyến — Chọn GIAO ĐẤU (Đấu Hạng Commander) hoặc Đấu Thường để chọn chế độ.";
}

/* ============================================================
   RANKED / CASUAL 60v60 PARTY & MATCHMAKING SCREEN
   ============================================================ */
function leaveCurrentParty() {
  if (state.party?.status === "searching") {
    sendWs({ type: "queue_cancel" });
  }
  sendWs({ type: "party_leave" });
  state.party = null;
  syncQueueTimer();
}

function openMatchmakingMode(qMode) {
  if (state.party && state.party.queueMode && state.party.queueMode !== qMode) {
    leaveCurrentParty();
  }
  state.queueMode = qMode;
  navigateTo("ranked");
}

function updateMatchmakingHeader() {
  const eb = $("ranked-eyebrow");
  const ttl = $("ranked-title");
  if (!eb || !ttl) return;
  if (state.queueMode === "casual_commander") {
    eb.textContent = "ĐẤU THƯỜNG · 60 VS 60 RTS";
    ttl.textContent = "COMMANDER";
  } else if (state.queueMode === "casual_normal") {
    eb.textContent = "ĐẤU THƯỜNG · AUTO AI 60 VS 60";
    ttl.textContent = "NORMAL BATTLE";
  } else {
    eb.textContent = "CHẾ ĐỘ CHÍNH THỨC · 60 VS 60 RTS";
    ttl.textContent = "ĐẤU HẠNG — COMMANDER";
  }
}

function ensurePartyConnection() {
  if (!state.serverOnline) return;
  connectPresenceSocket();
  if (!state.party) {
    sendWs({
      type: "party_create",
      commanderId: state.settings.commanderId,
      commanderName: state.settings.commanderName,
      avatar: state.settings.avatar,
      frame: state.settings.avatarFrame,
      queueMode: state.queueMode,
      forceNew: true,
    });
  } else if (state.party.status === "forming" && state.party.queueMode !== state.queueMode) {
    leaveCurrentParty();
    sendWs({
      type: "party_create",
      commanderId: state.settings.commanderId,
      commanderName: state.settings.commanderName,
      avatar: state.settings.avatar,
      frame: state.settings.avatarFrame,
      queueMode: state.queueMode,
      forceNew: true,
    });
  }
}

function syncQueueTimer() {
  if (state.queueTimerId) {
    clearInterval(state.queueTimerId);
    state.queueTimerId = null;
  }
  const searching = state.party?.status === "searching";
  $("queue-radar").classList.toggle("hidden", !searching);
  if (searching) {
    const start = state.party.queueStartedAt || Date.now();
    const tick = () => { $("queue-timer").textContent = fmtTime((Date.now() - start) / 1000); };
    tick();
    state.queueTimerId = setInterval(tick, 1000);
  }
}

function renderRankedScreen() {
  updateMatchmakingHeader();
  const members = state.party?.members || [{
    id: state.settings.commanderId,
    name: state.settings.commanderName,
    avatar: state.settings.avatar,
    frame: state.settings.avatarFrame,
    ready: true,
    isLeader: true,
    bots: [],
  }];
  const quota = Math.floor(RANKED_TEAM_BOTS / Math.max(1, members.length));
  $("ranked-quota-val").textContent = `${quota} BOT`;
  $("ranked-party-count").textContent = `${members.length} / 5`;
  $("btn-ranked-leave-party")?.classList.toggle("hidden", members.length <= 1);

  const grid = $("party-slots-grid");
  const cells = [];
  for (let i = 0; i < 5; i++) {
    const m = members[i];
    if (m) {
      const isMe = m.id === state.settings.commanderId;
      const botLines = m.bots?.length
        ? m.bots.map((b) => `${escapeHtml(b.label)} ×${b.count}`).join("<br>")
        : `<span class="muted">Chưa sắp xếp bot</span>`;
      cells.push(`
        <div class="party-slot occupied ${isMe ? "me" : ""}">
          <div class="avt-frame frame-${escapeHtml(m.frame || "gold")}" style="width:68px;height:68px;">
            <div class="commander-avatar">${renderAvatarHtml(m.avatar, m.name)}</div>
          </div>
          <div class="slot-name">${escapeHtml(m.name)} ${isMe ? "(Bạn)" : ""}</div>
          <div>${m.isLeader ? `<span class="badge-host">ĐỘI TRƯỞNG</span>` : m.ready ? `<span class="badge-ready">SẴN SÀNG</span>` : `<span class="badge-wait">ĐANG CHỌN</span>`}</div>
          <div class="slot-quota-tag">${quota} BOT</div>
          <div class="slot-squad-mini">${botLines}</div>
        </div>`);
    } else {
      cells.push(`
        <div class="party-slot empty sfx-hover" data-focus-friends="1">
          <div class="slot-plus">+</div>
          <div class="muted" style="font-size:12px;font-weight:800;">Mời đồng đội</div>
        </div>`);
    }
  }
  grid.innerHTML = cells.join("");
  grid.querySelectorAll("[data-focus-friends]").forEach((el) => {
    el.addEventListener("click", () => {
      sfx.play("click");
      state.friendsTab = "online";
      document.querySelectorAll(".f-tab").forEach((t) => t.classList.toggle("active", t.dataset.ftab === "online"));
      renderRankedFriends();
    });
  });

  const me = members.find((m) => m.id === state.settings.commanderId);
  const findBtn = $("btn-ranked-find");
  if (!state.serverOnline) {
    findBtn.textContent = "KẾT NỐI SERVER";
    findBtn.disabled = false;
    $("ranked-cta-note").textContent = "Chưa kết nối Server — Bấm để cấu hình";
  } else if (state.party?.status === "searching") {
    findBtn.textContent = "ĐANG TÌM...";
    findBtn.disabled = true;
    $("ranked-cta-note").textContent = "Đang tự động ghép đội 60 vs 60";
  } else if (me?.isLeader) {
    findBtn.textContent = "TÌM TRẬN";
    findBtn.disabled = false;
    $("ranked-cta-note").textContent = `Tổng phe: 60 bot (${quota} bot/người) · Tự động ghép ngẫu nhiên`;
  } else {
    findBtn.textContent = me?.ready ? "HỦY SẴN SÀNG" : "SẴN SÀNG";
    findBtn.disabled = false;
    $("ranked-cta-note").textContent = me?.ready ? "Chờ đội trưởng bấm Tìm trận" : "Chọn đội hình rồi bấm Sẵn sàng";
  }

  renderRankedFriends();
}

function renderRankedFriends() {
  const box = $("ranked-friends-list");
  const onlineMap = new Map(state.onlineCommanders.map((c) => [c.id, c]));
  const items = state.friendsTab === "friends"
    ? (state.settings.friends || []).map((f) => ({ ...f, online: onlineMap.has(f.id) }))
    : state.onlineCommanders.filter((c) => c.id !== state.settings.commanderId).map((c) => ({ ...c, online: true }));

  if (!items.length) {
    box.innerHTML = `<div class="empty-state" style="padding:16px;font-size:12px;">${state.friendsTab === "friends" ? "Chưa có bạn bè. Chuyển sang tab <strong>Đang online</strong> hoặc thêm bằng ID!" : "Chưa có người chơi khác online."}</div>`;
    return;
  }

  box.innerHTML = items.map((p) => {
    const isFriend = (state.settings.friends || []).some((f) => f.id === p.id);
    return `
      <div class="friend-row">
        <div class="friend-row-left">
          <div class="avt-frame frame-${escapeHtml(p.frame || "cyan")}" style="width:34px;height:34px;padding:2px;">
            <div class="commander-avatar" style="font-size:13px;">${renderAvatarHtml(p.avatar, p.name)}</div>
          </div>
          <div class="friend-row-meta">
            <strong>${escapeHtml(p.name)}</strong>
            <span class="${p.online ? "status-dot-on" : ""}">${p.online ? "● Online" : "Offline"}</span>
          </div>
        </div>
        <div class="btn-row">
          ${!isFriend ? `<button class="btn-ghost-sm sfx-hover" data-add-fr="${escapeHtml(p.id)}" data-fr-name="${escapeHtml(p.name)}">+Bạn</button>` : ""}
          ${p.online ? `<button class="btn-cyan sfx-hover" style="padding:5px 9px;font-size:11px;" data-invite-party="${escapeHtml(p.id)}">Mời</button>` : ""}
        </div>
      </div>`;
  }).join("");

  box.querySelectorAll("[data-invite-party]").forEach((btn) => btn.addEventListener("click", () => {
    sfx.play("click");
    sendWs({ type: "party_invite", targetId: btn.dataset.inviteParty });
    toast("Đã gửi lời mời tổ đội!", "ok");
  }));
  box.querySelectorAll("[data-add-fr]").forEach((btn) => btn.addEventListener("click", async () => {
    await api.addFriend({ id: btn.dataset.addFr, name: btn.dataset.frName });
    await reloadRegistry();
    sendWs({ type: "friend_request", targetId: btn.dataset.addFr });
    toast(`Đã thêm bạn ${btn.dataset.frName}!`, "ok");
  }));
}

/* ============================================================
   CUSTOM 2..5 FACTION ROOM HUB
   ============================================================ */
function renderCustomShield() {
  const n = state.createFactionCount;
  const maxAllowed = maxBotsForFactions(n);
  const slider = $("create-max-bots");
  slider.max = String(maxAllowed);
  if (Number(slider.value) > maxAllowed) slider.value = String(maxAllowed);
  const maxBots = Number(slider.value || 10);

  $("shield-faction-num").textContent = String(n);
  $("create-max-bots-val").textContent = String(maxBots);
  $("create-total-cap").textContent = String(n * maxBots);
  $("shield-map-label").textContent = `${MAP_LABELS[state.createMap] || "ĐỒNG CỎ"} (${MAP_SIZE_LABELS[state.createMapSize] || "LARGE"}) · ${maxBots} BOT/PHE`;
  const sizeHint = $("create-map-size-hint");
  if (sizeHint) {
    sizeHint.textContent = state.createMapSize === "default"
      ? "Bản đồ gốc Survev (~720–768) · Gọn nhẹ, nhịp độ giao tranh nhanh"
      : "960×960 · Mở rộng như Đấu Hạng, rải thêm nhiều công trình & loot";
  }

  $("shield-stars").innerHTML = Array.from({ length: n }, (_, i) =>
    `<span class="shield-star" style="background:${FACTION_COLORS[i]};box-shadow:0 0 10px ${FACTION_COLORS[i]}"></span>`,
  ).join("");
  $("shield-orbit").innerHTML = Array.from({ length: n }, (_, i) => {
    const angle = (i / n) * Math.PI * 2 - Math.PI / 2;
    return `<span class="orbit-gem" style="left:${50 + Math.cos(angle) * 50}%;top:${50 + Math.sin(angle) * 50}%;background:${FACTION_COLORS[i]};color:${FACTION_COLORS[i]}"></span>`;
  }).join("");
}

async function createCustomRoom() {
  if (!state.serverOnline) {
    toast("Chưa kết nối Server!", "err");
    return openSettingsTab("server");
  }
  leaveCurrentParty();
  const title = $("create-title").value.trim() || `Phòng của ${state.settings.commanderName}`;
  const maxBotsPerFaction = Number($("create-max-bots").value || 20);
  try {
    const res = await fetch(`${state.settings.serverUrl}/api/botbattle/rooms/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        hostName: state.settings.commanderName,
        commanderId: state.settings.commanderId,
        avatar: state.settings.avatar,
        frame: state.settings.avatarFrame,
        title,
        mapName: state.createMap,
        mapSize: state.createMapSize,
        battleMode: state.createBattleMode,
        factionCount: state.createFactionCount,
        maxBotsPerFaction,
      }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "create_failed");
    state.room = data.room;
    $("chat-feed").innerHTML = "";
    appendChatLine(`Đã tạo phòng ${data.roomCode}.`, true);
    sfx.play("join");
    connectPresenceSocket();
    sendWs({
      type: "join_room",
      roomCode: data.roomCode,
      commanderId: state.settings.commanderId,
      commanderName: state.settings.commanderName,
      avatar: state.settings.avatar,
      frame: state.settings.avatarFrame,
    });
    renderRoom();
    navigateTo("room");
  } catch (err) {
    toast(`Không tạo được phòng: ${err.message}`, "err");
  }
}

async function joinRoomByCode(code) {
  const clean = String(code || "").trim().toUpperCase();
  if (!clean) return toast("Hãy nhập mã phòng 6 ký tự.", "err");
  if (!state.serverOnline) {
    toast("Chưa kết nối Server!", "err");
    return openSettingsTab("server");
  }
  leaveCurrentParty();
  try {
    const res = await fetch(`${state.settings.serverUrl}/api/botbattle/rooms/join`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        roomCode: clean,
        commanderName: state.settings.commanderName,
        commanderId: state.settings.commanderId,
        avatar: state.settings.avatar,
        frame: state.settings.avatarFrame,
      }),
    });
    const data = await res.json();
    if (!data.ok) return toast(data.error === "room_not_found" ? "Không tìm thấy mã phòng." : `Lỗi: ${data.error}`, "err");
    state.room = data.room;
    $("chat-feed").innerHTML = "";
    appendChatLine(`Đã tham gia phòng ${data.roomCode}.`, true);
    sfx.play("join");
    $("join-code-modal").classList.add("hidden");
    connectPresenceSocket();
    sendWs({
      type: "join_room",
      roomCode: data.roomCode,
      commanderId: state.settings.commanderId,
      commanderName: state.settings.commanderName,
    });
    renderRoom();
    navigateTo("room");
  } catch (err) {
    toast(`Lỗi vào phòng: ${err.message}`, "err");
  }
}

function getMyCommander() {
  if (!state.room) return null;
  for (const f of state.room.factions) {
    const found = f.commanders.find((c) => c.id === state.settings.commanderId);
    if (found) return found;
  }
  return null;
}

function appendChatLine(text, isSys = false) {
  const feed = $("chat-feed");
  const el = document.createElement("div");
  el.className = `chat-line ${isSys ? "sys" : ""}`;
  el.textContent = text;
  feed.appendChild(el);
  feed.scrollTop = feed.scrollHeight;
}

function renderRoom() {
  if (!state.room) return;
  const r = state.room;
  const me = getMyCommander();
  const isHost = Boolean(me?.isHost);

  $("room-code-display").textContent = r.code;
  $("room-title-display").textContent = r.title;
  const modeLabel = r.battleMode === "commander" ? "COMMANDER RTS" : "AUTO BATTLE";
  $("room-meta-display").textContent = `${modeLabel} · ${MAP_LABELS[r.mapName] || r.mapName} (${MAP_SIZE_LABELS[r.mapSize || "large"]}) · ${r.factionCount} PHE · MAX ${r.maxBotsPerFaction} BOT/PHE · TỔNG ${r.totalBots}/${MAX_ROOM_BOTS}`;
  $("room-host-controls").classList.toggle("hidden", !isHost || r.matchType === "ranked" || r.matchType === "casual");
  if ($("room-battle-mode-select")) $("room-battle-mode-select").value = r.battleMode || "normal";
  $("room-map-select").value = r.mapName;
  if ($("room-map-size-select")) $("room-map-size-select").value = r.mapSize || "large";
  $("room-faction-count-select").value = String(r.factionCount);
  $("room-max-bots-input").max = String(maxBotsForFactions(r.factionCount));
  $("room-max-bots-input").value = String(r.maxBotsPerFaction);

  const cta = $("btn-room-cta");
  const note = $("room-cta-note");
  if (me) {
    if (me.isHost) {
      cta.classList.add("gold");
      cta.textContent = r.status === "in_match" ? "ĐANG CHIẾN ĐẤU" : "KHAI CHIẾN";
      cta.disabled = r.status === "in_match" || r.status === "starting";
      note.textContent = `Tổng bot: ${r.totalBots}/${MAX_ROOM_BOTS}`;
    } else {
      cta.classList.remove("gold");
      cta.disabled = r.status === "in_match";
      cta.textContent = me.ready ? "HỦY SẴN SÀNG" : "SẴN SÀNG";
      note.textContent = me.ready ? "Chờ chủ phòng khai chiến" : "Chọn bot rồi bấm Sẵn sàng";
    }
  }

  const grid = $("factions-grid");
  grid.innerHTML = r.factions.map((f, idx) => {
    const pct = Math.min(100, Math.round((f.usedBots / Math.max(1, f.maxBots)) * 100));
    const inThisFaction = me?.factionId === f.id;
    const commandersHtml = f.commanders.length
      ? f.commanders.map((c) => {
        const isMe = c.id === state.settings.commanderId;
        const botsHtml = c.bots.length
          ? `<div class="bot-tree-list">${c.bots.map((b) => `<div class="bot-leaf"><span>↳ ${escapeHtml(b.label)}</span><strong>×${b.count}</strong></div>`).join("")}</div>`
          : `<div class="muted" style="font-size:11px;margin-top:5px;">Chưa chọn bot</div>`;
        return `
          <div class="cmd-node ${isMe ? "me" : ""}">
            <div class="cmd-head">
              <span class="cmd-name">${escapeHtml(c.name)} ${isMe ? "(Bạn)" : ""}</span>
              <div>
                ${c.isHost ? `<span class="badge-host">CHỦ</span>` : c.ready ? `<span class="badge-ready">SẴN SÀNG</span>` : `<span class="badge-wait">ĐANG CHỌN</span>`}
                ${isHost && !c.isHost ? `<button class="btn-ghost-sm sfx-hover" data-kick="${escapeHtml(c.id)}">×</button>` : ""}
              </div>
            </div>
            ${botsHtml}
            ${isMe && r.status === "lobby" ? `<button class="btn-squad-pick sfx-hover" data-open-picker="1">+ Chọn Đội Hình Bot</button>` : ""}
          </div>`;
      }).join("")
      : `<div class="muted" style="font-size:12px;text-align:center;margin-top:26px;">Chưa có chỉ huy</div>`;
    return `
      <div class="faction-col" style="--f-color:${escapeHtml(f.color)};animation-delay:${idx * 55}ms">
        <div class="faction-head">
          <span class="faction-name">${escapeHtml(f.name)}</span>
          ${!inThisFaction && r.status === "lobby" ? `<button class="btn-ghost-sm sfx-hover" data-switch-faction="${f.id}">Vào phe</button>` : ""}
        </div>
        <div class="faction-cap-bar"><div class="faction-cap-fill" style="width:${pct}%"></div></div>
        <div class="faction-cap-text"><span>Bot: ${f.usedBots}/${f.maxBots}</span><span>${f.commanders.length} chỉ huy</span></div>
        <div class="tree-commanders">${commandersHtml}</div>
      </div>`;
  }).join("");

  grid.querySelectorAll("[data-switch-faction]").forEach((btn) => btn.addEventListener("click", () => {
    sfx.play("faction");
    sendWs({ type: "switch_faction", factionId: Number(btn.dataset.switchFaction) });
  }));
  grid.querySelectorAll("[data-kick]").forEach((btn) => btn.addEventListener("click", () => sendWs({ type: "kick_player", targetId: btn.dataset.kick })));
  grid.querySelectorAll("[data-open-picker]").forEach((btn) => btn.addEventListener("click", () => openBotPicker("custom")));

  renderMatchOverlay();
  if (r.status === "finished") renderVictoryModal();
  else $("victory-modal").classList.add("hidden");
}

function renderMatchOverlay() {
  const overlay = $("match-overlay");
  if (!state.room || state.room.status !== "in_match") return overlay.classList.add("hidden");
  overlay.classList.remove("hidden");
  const m = state.room.match || {};
  $("match-timer").textContent = fmtTime(m.timeRunning || 0);
  const statsByTeam = new Map((m.factionStats || []).map((s) => [s.teamId, s]));
  $("live-factions-bars").innerHTML = state.room.factions.map((f) => {
    const st = statsByTeam.get(f.id) || { alive: f.usedBots, downed: 0, dead: 0, total: f.usedBots, kills: 0 };
    const pct = st.total > 0 ? Math.round((st.alive / st.total) * 100) : 0;
    return `
      <div class="live-bar-row" style="--f-color:${escapeHtml(f.color)}">
        <div class="live-bar-head"><span>${escapeHtml(f.name)}</span><span>Sống: ${st.alive}/${st.total} · Gục: ${st.downed} · Kills: ${st.kills}</span></div>
        <div class="live-bar-track"><div class="live-bar-fill" style="width:${pct}%"></div></div>
      </div>`;
  }).join("");
  $("local-bot-status").textContent = `Bot cục bộ: ${state.localBotStatus.running} đang chạy / ${state.localBotStatus.total} đã phóng (Lỗi: ${state.localBotStatus.failed})`;
}

function renderVictoryModal() {
  if (!state.room?.match) return;
  const winner = state.room.factions.find((f) => f.id === state.room.match.winningTeamId);
  $("victory-faction-name").textContent = winner ? `${winner.name} CHIẾN THẮNG!` : "TRẬN ĐẤU KẾT THÚC";
  $("victory-faction-name").style.color = winner ? winner.color : "#fae39c";
  const statsByTeam = new Map((state.room.match.factionStats || []).map((s) => [s.teamId, s]));
  $("victory-table").innerHTML = state.room.factions.map((f) => {
    const st = statsByTeam.get(f.id) || { alive: 0, total: f.usedBots, kills: 0 };
    return `<div class="victory-row" style="--f-color:${escapeHtml(f.color)}"><strong>${escapeHtml(f.name)}</strong><span>Sống: ${st.alive}/${st.total} · Kills: ${st.kills}</span></div>`;
  }).join("");
  $("victory-modal").classList.remove("hidden");
}

/* ============================================================
   CLEAN ARMORY & PER-BOT CONFIG
   ============================================================ */
function renderArmory() {
  const grid = $("bots-grid");
  $("armory-summary-text").textContent = `${state.bots.length} bot đã kiểm định · Bấm vào thẻ bot để cấu hình, kiểm tra lại hoặc xóa.`;
  if (!state.bots.length) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;padding:56px;">Chưa có bot nào. Bấm <strong>+ ĐĂNG KÝ BOT</strong> góc dưới phải.</div>`;
    return;
  }
  grid.innerHTML = state.bots.map((b, idx) => {
    const name = botDisplayName(b);
    const color = botColor(b, idx);
    return `
      <div class="bot-hero-card sfx-hover" style="--b-color:${escapeHtml(color)};animation-delay:${idx * 40}ms" data-open-bot="${b.id}">
        <div class="bot-emblem"><span>${escapeHtml(name.charAt(0).toUpperCase())}</span></div>
        <div class="bot-hero-name">${escapeHtml(name)}</div>
        <div class="bot-hero-tags">
          <span class="lang-badge">${escapeHtml(b.language)}</span>
          <span class="cmd-ready-badge ${b.commanderReady ? "" : "auto"}">${b.commanderReady ? "COMMANDER READY" : "AUTO AI"}</span>
          <span class="verified-dot">✓ v${b.protocolVersion || 1029}</span>
        </div>
      </div>`;
  }).join("");

  grid.querySelectorAll("[data-open-bot]").forEach((el) => el.addEventListener("click", () => openBotConfigModal(el.dataset.openBot)));
}

function openBotConfigModal(botId) {
  const bot = state.bots.find((b) => b.id === botId);
  if (!bot) return;
  state.editingBotId = bot.id;
  state.editingBotColor = bot.config?.color || "#c89b3c";
  $("bc-title").textContent = `Cấu hình: ${botDisplayName(bot)}`;
  $("bc-display-name").value = bot.config?.displayName || "";
  $("bc-meta-readonly").value = `${bot.language.toUpperCase()} · v${bot.protocolVersion || 1029}`;
  $("bc-touch-mode").value = bot.config?.touchMove === true ? "touch" : bot.config?.touchMove === false ? "wasd" : "inherit";
  $("bc-tick-hz").value = bot.config?.tickHz ?? "";
  $("bc-extra-args").value = bot.config?.extraArgs || "";
  $("bc-path-detail").textContent = bot.path;
  document.querySelectorAll("#bc-color-swatches button").forEach((sw) => sw.classList.toggle("active", sw.dataset.color === state.editingBotColor));
  openModal("bot-config-modal");
}

/* ============================================================
   FULL-SCREEN INTERACTIVE BOT STUDIO (#screen-bot-studio)
   ============================================================ */
function openBotStudioFrom(origin) {
  state.returnScreen = origin;
  const rt = state.settings.botRuntime || {};
  $("bs-tick-hz").value = String(rt.defaultTickHz ?? 25);
  $("bs-stagger-ms").value = String(rt.launchStaggerMs ?? 120);
  $("bs-ram-mb").value = String(rt.nodeMaxRamMb ?? 256);
  state.studioMoveMode = rt.defaultTouchMove ? "touch" : "wasd";

  state.draftPresets = (state.settings.presets || []).map((p) => ({
    ...p,
    shares: (p.shares || []).map((s) => ({ ...s })),
  }));
  state.editingPresetId = state.settings.activePresetId || state.draftPresets[0]?.id || "p1";
  navigateTo("bot-studio");
}

function distributeByShares(shares, quota) {
  const valid = (shares || []).filter((s) => state.bots.some((b) => b.id === s.botId) && Number(s.weight) > 0);
  if (!valid.length) return [];
  const totalW = valid.reduce((s, x) => s + Number(x.weight), 0);
  const scaled = valid.map((s) => {
    const exact = (Number(s.weight) / totalW) * quota;
    const floor = Math.floor(exact);
    return { botId: s.botId, floor, rem: exact - floor };
  });
  let sum = scaled.reduce((s, x) => s + x.floor, 0);
  const order = [...scaled].sort((a, b) => b.rem - a.rem);
  let i = 0;
  while (sum < quota && order.length > 0) {
    order[i % order.length].floor += 1;
    sum++;
    i++;
  }
  return scaled.filter((x) => x.floor > 0).map((x) => ({ botId: x.botId, count: x.floor }));
}

function updateStudioEngineUI() {
  const hz = Number($("bs-tick-hz").value || 25);
  const stagger = Number($("bs-stagger-ms").value || 120);
  const ram = Number($("bs-ram-mb").value || 256);
  $("bs-tick-val").textContent = String(hz);
  $("bs-stagger-val").textContent = String(stagger);
  $("bs-ram-val").textContent = String(ram);

  document.querySelectorAll("#bs-move-tiles .move-tile").forEach((t) => {
    t.classList.toggle("active", t.dataset.move === state.studioMoveMode);
  });

  const activeProfile = hz <= 20 && ram <= 224 ? "smooth" : hz >= 32 && ram >= 320 ? "max" : hz === 25 && ram === 256 ? "balanced" : "";
  document.querySelectorAll("#bs-perf-profiles .perf-chip").forEach((c) => {
    c.classList.toggle("active", c.dataset.profile === activeProfile);
  });

  const score = hz * 1.4 + ram * 0.08 - stagger * 0.04;
  const meter = $("bs-load-meter");
  meter.className = "load-meter";
  if (score < 46) {
    meter.textContent = "Tải dự kiến (60 bot): Nhẹ · Mượt trên mọi máy";
  } else if (score < 64) {
    meter.textContent = "Tải dự kiến (60 bot): Cân bằng · Khuyên dùng";
    meter.classList.add("warn");
  } else {
    meter.textContent = "Tải dự kiến (60 bot): Cao · Cần CPU/RAM mạnh";
    meter.classList.add("heavy");
  }
}

function renderBotStudio() {
  updateStudioEngineUI();

  $("bs-preset-tabs").innerHTML = state.draftPresets.map((p) =>
    `<button type="button" class="preset-btn sfx-hover ${p.id === state.editingPresetId ? "active" : ""}" data-pid="${p.id}">${escapeHtml(p.name)}</button>`,
  ).join("");
  $("bs-preset-tabs").querySelectorAll("[data-pid]").forEach((b) => b.addEventListener("click", () => {
    sfx.play("click");
    state.editingPresetId = b.dataset.pid;
    renderBotStudio();
  }));

  const cur = state.draftPresets.find((p) => p.id === state.editingPresetId);
  if (!cur) return;
  $("bs-preset-name").value = cur.name || "";

  const shareMap = new Map((cur.shares || []).map((s) => [s.botId, Number(s.weight || 0)]));
  const totalW = [...shareMap.values()].reduce((a, b) => a + b, 0);
  const dist60 = distributeByShares(cur.shares, 60);
  const count60Map = new Map(dist60.map((x) => [x.botId, x.count]));
  const colorById = new Map(state.bots.map((b, idx) => [b.id, botColor(b, idx)]));

  // 1. Live 60-Bot Army Dots Visualizer
  const dots = [];
  for (const seg of dist60) {
    const col = colorById.get(seg.botId) || "#c89b3c";
    for (let i = 0; i < seg.count; i++) {
      dots.push(`<span class="army-dot filled" style="background:${col};color:${col}"></span>`);
    }
  }
  while (dots.length < 60) {
    dots.push(`<span class="army-dot"></span>`);
  }
  $("bs-army-dots").innerHTML = dots.join("");

  // 2. Segmented Proportion Bar
  $("bs-ratio-bar").innerHTML = dist60.length
    ? dist60.map((seg) => `<div class="ratio-seg" style="width:${(seg.count / 60) * 100}%;background:${colorById.get(seg.botId) || "#c89b3c"}"></div>`).join("")
    : "";

  // 3. Quota Breakdown Chips (1..5 players)
  $("bs-quota-preview").innerHTML = [1, 2, 3, 4, 5].map((n) =>
    `<span class="q-chip">${n} người: <strong>${60 / n}</strong></span>`,
  ).join("");

  // 4. Interactive Bot Deck Rows
  const deck = $("bs-preset-shares");
  if (!state.bots.length) {
    deck.innerHTML = `<div class="empty-state">Kho bot đang trống. Hãy đăng ký bot ở <strong>Kho Bot</strong> trước!</div>`;
    return;
  }

  deck.innerHTML = state.bots.map((b, idx) => {
    const col = botColor(b, idx);
    const name = botDisplayName(b);
    const w = shareMap.get(b.id) || 0;
    const pct = totalW > 0 ? Math.round((w / totalW) * 100) : 0;
    const c60 = count60Map.get(b.id) || 0;
    return `
      <div class="studio-bot-row" style="--b-color:${escapeHtml(col)}">
        <div class="studio-bot-top">
          <div class="studio-bot-ident">
            <span class="studio-mini-emblem">${escapeHtml(name.charAt(0).toUpperCase())}</span>
            <div>
              <strong style="color:#fae39c">${escapeHtml(name)}</strong>
              <div class="muted" style="font-size:11px;">${escapeHtml(b.language)}</div>
            </div>
          </div>
          <div class="studio-bot-metrics">
            <span class="pct-tag">${pct}%</span>
            <span class="cnt-tag">${c60} / 60 bot</span>
          </div>
        </div>
        <div class="studio-slider-row">
          <input type="range" min="0" max="60" value="${w}" data-bs-slider="${b.id}" />
          <button class="btn-ghost-sm sfx-hover" data-bs-zero="${b.id}">0</button>
          <button class="btn-ghost-sm sfx-hover" data-bs-solo="${b.id}">100%</button>
        </div>
      </div>`;
  }).join("");

  deck.querySelectorAll("[data-bs-slider]").forEach((sl) => sl.addEventListener("input", () => {
    const id = sl.dataset.bsSlider;
    const val = Number(sl.value || 0);
    shareMap.set(id, val);
    cur.shares = [...shareMap.entries()].filter(([, wt]) => wt > 0).map(([botId, weight]) => ({ botId, weight }));
    renderBotStudio();
  }));
  deck.querySelectorAll("[data-bs-zero]").forEach((btn) => btn.addEventListener("click", () => {
    shareMap.set(btn.dataset.bsZero, 0);
    cur.shares = [...shareMap.entries()].filter(([, wt]) => wt > 0).map(([botId, weight]) => ({ botId, weight }));
    sfx.play("counter", false);
    renderBotStudio();
  }));
  deck.querySelectorAll("[data-bs-solo]").forEach((btn) => btn.addEventListener("click", () => {
    cur.shares = [{ botId: btn.dataset.bsSolo, weight: 60 }];
    sfx.play("pick");
    renderBotStudio();
  }));
}

function applyPresetToQuota(quota, presetId = state.settings.activePresetId) {
  if (!state.bots.length) {
    toast("Kho bot đang trống!", "err");
    return null;
  }
  const active = (state.settings.presets || []).find((p) => p.id === presetId) || state.settings.presets?.[0];
  let dist = distributeByShares(active?.shares, quota);
  if (!dist.length) {
    dist = [{ botId: state.bots[0].id, count: quota }];
  }
  return dist.map((x) => {
    const bot = state.bots.find((b) => b.id === x.botId);
    return { id: bot.id, label: botDisplayName(bot), count: x.count, botRole: bot.botRole || "rl" };
  });
}

/* ============================================================
   UPGRADED INTERACTIVE SQUAD PICKER MODAL
   ============================================================ */
function openBotPicker(mode = "custom") {
  state.pickerMode = mode;
  sfx.play("pick");

  if (mode === "ranked") {
    const members = state.party?.members || [{ id: state.settings.commanderId, bots: [] }];
    const quota = Math.floor(RANKED_TEAM_BOTS / Math.max(1, members.length));
    state.pickerMaxAllowed = quota;
    $("picker-title").textContent = `SẮP XẾP ĐỘI HÌNH (${quota} BOT)`;
    const me = members.find((m) => m.id === state.settings.commanderId);
    state.pickerCounts = {};
    for (const b of state.bots) {
      const ex = me?.bots?.find((x) => x.id === b.id);
      state.pickerCounts[b.id] = ex ? ex.count : 0;
    }
  } else {
    const me = getMyCommander();
    if (!state.room || !me) return;
    const faction = state.room.factions.find((f) => f.id === me.factionId);
    const usedByOthers = Math.max(0, (faction?.usedBots || 0) - me.bots.reduce((s, b) => s + b.count, 0));
    state.pickerMaxAllowed = Math.max(0, state.room.maxBotsPerFaction - usedByOthers);
    $("picker-title").textContent = `SẮP XẾP ĐỘI HÌNH (TỐI ĐA ${state.pickerMaxAllowed} BOT)`;
    state.pickerCounts = {};
    for (const b of state.bots) {
      const ex = me.bots.find((x) => x.id === b.id);
      state.pickerCounts[b.id] = ex ? ex.count : 0;
    }
  }

  // Preset quick chips
  $("picker-preset-chips").innerHTML = (state.settings.presets || []).map((p) =>
    `<button class="btn-ghost-sm sfx-hover" data-apply-preset="${p.id}">${escapeHtml(p.name)}</button>`,
  ).join("");
  $("picker-preset-chips").querySelectorAll("[data-apply-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const applied = applyPresetToQuota(state.pickerMaxAllowed, btn.dataset.applyPreset);
      if (!applied) return;
      for (const b of state.bots) state.pickerCounts[b.id] = 0;
      for (const item of applied) state.pickerCounts[item.id] = item.count;
      sfx.play("pick");
      renderPickerList();
    });
  });

  renderPickerList();
  $("bot-picker-modal").classList.remove("hidden");
}

function renderPickerList() {
  const max = state.pickerMaxAllowed;
  const sum = Object.values(state.pickerCounts).reduce((a, b) => a + b, 0);
  const rem = Math.max(0, max - sum);

  $("picker-cap-info").textContent = state.pickerMode === "ranked"
    ? `Đã chọn: ${sum} / ${max} bot ${rem > 0 ? `(còn thiếu ${rem})` : "✓ Đủ đội hình"}`
    : `Đã chọn: ${sum} / ${max} slot (còn trống ${rem})`;

  // Segmented visual bar
  $("picker-ratio-bar").innerHTML = state.bots.map((b, idx) => {
    const cnt = state.pickerCounts[b.id] || 0;
    if (cnt <= 0 || max <= 0) return "";
    return `<div class="ratio-seg" style="width:${(cnt / max) * 100}%;background:${botColor(b, idx)}"></div>`;
  }).join("");

  if (!state.bots.length) {
    $("picker-list").innerHTML = `<div class="empty-state">Chưa có bot nào. Bấm <strong>+ Nạp Bot Mới</strong> bên dưới!</div>`;
    return;
  }

  $("picker-list").innerHTML = state.bots.map((b, idx) => {
    const col = botColor(b, idx);
    const cnt = state.pickerCounts[b.id] || 0;
    const otherSum = sum - cnt;
    const maxForThis = Math.max(0, max - otherSum);
    return `
      <div class="squad-alloc-card" style="--b-color:${escapeHtml(col)}">
        <div class="squad-alloc-top">
          <div class="studio-bot-ident">
            <span class="studio-mini-emblem">${escapeHtml(botDisplayName(b).charAt(0).toUpperCase())}</span>
            <div>
              <strong style="color:#fae39c">${escapeHtml(botDisplayName(b))}</strong>
              <div class="muted" style="font-size:11px;">${escapeHtml(b.language)} · ${max > 0 ? Math.round((cnt / max) * 100) : 0}%</div>
            </div>
          </div>
          <div class="squad-alloc-controls">
            <button class="step-btn" data-step="-5" data-bid="${b.id}">-5</button>
            <button class="step-btn" data-step="-1" data-bid="${b.id}">-</button>
            <input type="number" class="alloc-count-input" min="0" max="${maxForThis}" value="${cnt}" data-num="${b.id}" />
            <button class="step-btn" data-step="1" data-bid="${b.id}">+</button>
            <button class="step-btn" data-step="5" data-bid="${b.id}">+5</button>
            <button class="step-btn max-btn" data-fill="${b.id}">Tối đa</button>
          </div>
        </div>
        <input type="range" class="squad-alloc-slider" min="0" max="${max}" value="${cnt}" data-pslider="${b.id}" />
      </div>`;
  }).join("");

  const setBotCount = (id, rawVal) => {
    const other = Object.entries(state.pickerCounts).filter(([k]) => k !== id).reduce((s, [, v]) => s + v, 0);
    const clamped = Math.max(0, Math.min(max - other, Math.floor(Number(rawVal) || 0)));
    state.pickerCounts[id] = clamped;
    renderPickerList();
  };

  $("picker-list").querySelectorAll("[data-step]").forEach((btn) => btn.addEventListener("click", () => {
    const id = btn.dataset.bid;
    const delta = Number(btn.dataset.step);
    sfx.play("counter", delta > 0);
    setBotCount(id, (state.pickerCounts[id] || 0) + delta);
  }));
  $("picker-list").querySelectorAll("[data-fill]").forEach((btn) => btn.addEventListener("click", () => {
    sfx.play("pick");
    setBotCount(btn.dataset.fill, max);
  }));
  $("picker-list").querySelectorAll("[data-pslider]").forEach((sl) => sl.addEventListener("input", () => {
    setBotCount(sl.dataset.pslider, sl.value);
  }));
  $("picker-list").querySelectorAll("[data-num]").forEach((inp) => inp.addEventListener("change", () => {
    setBotCount(inp.dataset.num, inp.value);
  }));
}

/* ============================================================
   DEDICATED COMMANDER PROFILE SCREEN
   ============================================================ */
function renderProfileScreen() {
  const s = state.settings;
  state.profileFrame = s.avatarFrame || "gold";
  $("prof-avt-frame").className = `avt-frame avt-xl frame-${state.profileFrame}`;
  $("prof-avatar-display").innerHTML = renderAvatarHtml(s.avatar, s.commanderName);
  $("prof-commander-id").textContent = s.commanderId;
  $("prof-name-input").value = s.commanderName;
  $("prof-bio-input").value = s.bio || "";
  document.querySelectorAll("#frame-swatches .frame-swatch").forEach((sw) => sw.classList.toggle("active", sw.dataset.frame === state.profileFrame));

  const matches = s.stats?.matches || 0;
  const wins = s.stats?.wins || 0;
  $("prof-stat-matches").textContent = String(matches);
  $("prof-stat-wins").textContent = String(wins);
  $("prof-stat-winrate").textContent = matches > 0 ? `${Math.round((wins / matches) * 100)}%` : "0%";
  $("prof-stat-bots").textContent = String(state.bots.length);

  const favs = (s.favoriteBotIds || []).map((id) => state.bots.find((b) => b.id === id)).filter(Boolean);
  const shown = favs.length ? favs : state.bots.slice(0, 3);
  $("showcase-bots-grid").innerHTML = [0, 1, 2].map((i) => {
    const b = shown[i];
    if (!b) return `<div class="showcase-slot muted">Trống</div>`;
    return `<div class="showcase-slot"><strong>${escapeHtml(botDisplayName(b))}</strong><div class="muted" style="font-size:11px;margin-top:4px;">${escapeHtml(b.language)}</div></div>`;
  }).join("");

  renderProfileFriends();
}

function renderProfileFriends() {
  const box = $("prof-friends-list");
  const onlineSet = new Set(state.onlineCommanders.map((c) => c.id));
  const friends = state.settings.friends || [];
  if (!friends.length) {
    box.innerHTML = `<div class="empty-state">Bạn chưa thêm bạn bè nào. Nhập ID Chỉ huy phía trên để kết bạn!</div>`;
    return;
  }
  box.innerHTML = friends.map((f) => `
    <div class="friend-row">
      <div class="friend-row-left">
        <div class="avt-frame frame-${escapeHtml(f.frame || "cyan")}" style="width:36px;height:36px;padding:2px;">
          <div class="commander-avatar" style="font-size:14px;">${renderAvatarHtml(f.avatar, f.name)}</div>
        </div>
        <div class="friend-row-meta">
          <strong>${escapeHtml(f.name)}</strong>
          <span class="${onlineSet.has(f.id) ? "status-dot-on" : ""}">${onlineSet.has(f.id) ? "● Đang online" : `Offline · ${escapeHtml(f.id)}`}</span>
        </div>
      </div>
      <div class="btn-row">
        ${onlineSet.has(f.id) ? `<button class="btn-cyan sfx-hover" style="padding:5px 10px;font-size:11px;" data-prof-inv="${escapeHtml(f.id)}">Mời</button>` : ""}
        <button class="btn-danger sfx-hover" style="padding:5px 10px;font-size:11px;" data-prof-rm="${escapeHtml(f.id)}">Xóa</button>
      </div>
    </div>`).join("");

  box.querySelectorAll("[data-prof-inv]").forEach((btn) => btn.addEventListener("click", () => {
    sendWs({ type: "party_invite", targetId: btn.dataset.profInv });
    toast("Đã gửi lời mời Đấu Hạng!", "ok");
  }));
  box.querySelectorAll("[data-prof-rm]").forEach((btn) => btn.addEventListener("click", async () => {
    await api.removeFriend(btn.dataset.profRm);
    await reloadRegistry();
    renderProfileFriends();
  }));
}

/* ============================================================
   VALIDATOR & REGISTRY
   ============================================================ */
function resetProbeSteps() {
  document.querySelectorAll(".probe-step").forEach((el) => el.classList.remove("active", "done"));
}

function showIncompatibleModal(validation) {
  sfx.play("error");
  $("incompat-path").textContent = validation?.resolvedPath || validation?.inputPath || "";
  $("incompat-errors").innerHTML = (validation?.errors || ["Bot không đạt chuẩn tương thích."]).map((e) => `<li>${escapeHtml(e)}</li>`).join("");
  const stderrBox = $("incompat-stderr");
  if (validation?.stderrTail) {
    stderrBox.textContent = validation.stderrTail;
    stderrBox.classList.remove("hidden");
  } else stderrBox.classList.add("hidden");

  const guide = validation?.conversionGuide;
  $("incompat-guide").open = false;
  if (guide) {
    $("guide-summary").textContent = guide.summary || "";
    $("guide-steps").innerHTML = (guide.steps || []).map((s) => `<li>${escapeHtml(s)}</li>`).join("");
    state.lastManifestTemplate = guide.manifestTemplate || "";
    $("guide-manifest").textContent = state.lastManifestTemplate;
  }
  $("incompatible-modal").classList.remove("hidden");
}

async function addBotFromPath(picked) {
  if (!picked) {
    state.pickerReopenAfterAdd = false;
    return;
  }
  resetProbeSteps();
  $("validator-modal").classList.remove("hidden");
  const res = await api.validateAndAddBot(picked);
  $("validator-modal").classList.add("hidden");
  if (res.ok && res.bot) {
    await reloadRegistry();
    toast(`Đã nạp bot "${res.bot.name}" (${res.bot.language})!`, "ok");
    if (state.pickerReopenAfterAdd) {
      state.pickerReopenAfterAdd = false;
      openBotPicker(state.pickerMode);
    }
  } else {
    state.pickerReopenAfterAdd = false;
    showIncompatibleModal(res.validation || { inputPath: picked, errors: [res.error || "Không tương thích."] });
  }
}

async function reloadRegistry() {
  const data = await api.getRegistryAll();
  state.settings = data.settings;
  state.bots = data.bots || [];
  $("set-server-url").value = state.settings.serverUrl;
  $("set-spectate-url").value = state.settings.spectateBaseUrl;
  $("gfx-quality").value = state.settings.graphics?.quality || "high";
  $("gfx-lobby-bg").value = state.settings.graphics?.lobbyBg || "faction";
  $("gfx-particles").checked = state.settings.graphics?.particles !== false;
  $("gfx-parallax").checked = state.settings.graphics?.parallax !== false;
  $("gfx-transitions").checked = state.settings.graphics?.transitions !== false;
  $("gfx-blur").checked = state.settings.graphics?.glassBlur !== false;
  $("runtime-info").textContent = `Node runtime: ${data.nodeRuntime} · Nền tảng: ${data.platform} · Dữ liệu: ${data.filePath}`;
  applyGraphicsSettings();
  renderArmory();
  updateProfileAndBadges();
}

async function saveAndTestServer() {
  sfx.play("click");
  const next = await api.saveSettings({
    serverUrl: $("set-server-url").value,
    spectateBaseUrl: $("set-spectate-url").value,
  });
  state.settings = next;
  const health = await api.testServerHealth(next.serverUrl);
  state.serverOnline = Boolean(health.ok);
  $("settings-status").textContent = health.ok
    ? `✓ Kết nối thành công (v${health.data?.protocolVersion ?? 1029})`
    : `✕ ${health.error}`;
  $("settings-status").style.color = health.ok ? "#6ee7b7" : "#fca5a5";
  if (health.ok) sfx.play("botAdded");
  else sfx.play("error");
  updateProfileAndBadges();
  await checkServerHealth();
}

function openArmoryFrom(origin) {
  state.returnScreen = origin;
  navigateTo("armory");
}

function openProfileFrom(origin) {
  state.returnScreen = origin;
  navigateTo("profile");
}

/* ============================================================
   EVENTS
   ============================================================ */
function bindEvents() {
  document.addEventListener("pointerenter", (e) => {
    if (e.target?.closest?.(".sfx-hover, button")) sfx.play("hover");
  }, true);

  document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => closeModal(b.dataset.close)));

  document.querySelectorAll(".s-tab").forEach((b) => b.addEventListener("click", () => {
    sfx.play("click");
    document.querySelectorAll(".s-tab").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".s-pane").forEach((p) => p.classList.toggle("active", p.id === `stab-${b.dataset.stab}`));
  }));

  ["btn-audio-toggle", "btn-ranked-audio", "btn-custom-audio", "btn-room-audio", "btn-studio-audio"].forEach((id) => {
    $(id).addEventListener("click", () => { sfx.toggleMute(); syncAudioUI(); });
  });
  ["server-lamp", "btn-home-network", "btn-ranked-network", "btn-custom-network"].forEach((id) => {
    $(id).addEventListener("click", () => openSettingsTab("server"));
  });
  ["btn-open-settings", "btn-ranked-settings", "btn-custom-settings", "btn-room-settings", "btn-armory-settings", "btn-profile-settings", "btn-studio-settings"].forEach((id) => {
    $(id).addEventListener("click", () => openSettingsTab("server"));
  });

  $("set-bgm-vol").addEventListener("input", () => {
    const v = Number($("set-bgm-vol").value) / 100;
    $("set-bgm-val").textContent = `${Math.round(v * 100)}%`;
    sfx.setBgmVolume(v);
  });
  $("set-sfx-vol").addEventListener("input", () => {
    const v = Number($("set-sfx-vol").value) / 100;
    $("set-sfx-val").textContent = `${Math.round(v * 100)}%`;
    sfx.setSfxVolume(v);
  });
  $("set-bgm-track").addEventListener("change", () => sfx.setBgmTrack($("set-bgm-track").value));
  $("btn-save-graphics").addEventListener("click", async () => {
    const graphics = {
      quality: $("gfx-quality").value,
      lobbyBg: $("gfx-lobby-bg").value,
      particles: $("gfx-particles").checked,
      parallax: $("gfx-parallax").checked,
      transitions: $("gfx-transitions").checked,
      glassBlur: $("gfx-blur").checked,
    };
    state.settings = await api.saveSettings({ graphics });
    applyGraphicsSettings();
    toast("Đã áp dụng cài đặt đồ họa!", "ok");
  });
  $("btn-save-settings").addEventListener("click", saveAndTestServer);
  $("btn-test-server").addEventListener("click", saveAndTestServer);
  $("btn-open-contract").addEventListener("click", () => api.openContractDoc());

  // Home navigation
  $("home-profile-btn").addEventListener("click", () => openProfileFrom("home"));
  $("btn-home-custom").addEventListener("click", () => navigateTo("casual-modes"));
  $("btn-home-ranked").addEventListener("click", () => openMatchmakingMode("ranked_commander"));

  // Casual modes selector
  $("btn-modes-back").addEventListener("click", () => navigateTo("home"));
  $("btn-modes-bot-settings").addEventListener("click", () => openBotStudioFrom("casual-modes"));
  $("btn-modes-audio").addEventListener("click", () => { sfx.toggleMute(); syncAudioUI(); });
  $("btn-modes-settings").addEventListener("click", () => openSettingsTab("server"));
  $("btn-mode-commander").addEventListener("click", () => openMatchmakingMode("casual_commander"));
  $("btn-mode-normal").addEventListener("click", () => openMatchmakingMode("casual_normal"));
  $("btn-mode-custom").addEventListener("click", () => navigateTo("custom"));

  $("dock-armory").addEventListener("click", () => openArmoryFrom("home"));
  $("dock-bot-settings").addEventListener("click", () => openBotStudioFrom("home"));
  $("dock-quick-add").addEventListener("click", async () => {
    sfx.play("click");
    await addBotFromPath(await api.pickBotFolder());
  });

  // Ranked / Casual Matchmaking screen — leaving explicitly exits the party!
  $("btn-ranked-back").addEventListener("click", () => {
    const dest = state.queueMode === "ranked_commander" ? "home" : "casual-modes";
    leaveCurrentParty();
    navigateTo(dest);
  });
  $("btn-ranked-leave-party").addEventListener("click", () => {
    leaveCurrentParty();
    ensurePartyConnection();
    toast("Đã rời tổ đội cũ và tạo tổ đội mới.", "");
  });
  $("btn-ranked-bot-settings").addEventListener("click", () => openBotStudioFrom("ranked"));
  $("btn-ranked-armory").addEventListener("click", () => openArmoryFrom("ranked"));
  $("btn-ranked-squad").addEventListener("click", () => openBotPicker("ranked"));
  $("btn-ranked-preset").addEventListener("click", () => {
    const members = state.party?.members || [{ id: state.settings.commanderId }];
    const quota = Math.floor(RANKED_TEAM_BOTS / Math.max(1, members.length));
    const bots = applyPresetToQuota(quota);
    if (bots) {
      sendWs({ type: "party_set_bots", bots });
      toast(`Đã áp dụng Preset (${quota} bot)!`, "ok");
    }
  });
  $("btn-ranked-find").addEventListener("click", () => {
    if (!state.serverOnline) return openSettingsTab("server");
    const members = state.party?.members || [];
    const me = members.find((m) => m.id === state.settings.commanderId);
    if (me?.isLeader) sendWs({ type: "queue_start", queueMode: state.queueMode });
    else if (me) sendWs({ type: "party_set_ready", ready: !me.ready });
    else ensurePartyConnection();
  });
  $("btn-cancel-queue").addEventListener("click", () => sendWs({ type: "queue_cancel" }));
  document.querySelectorAll(".f-tab").forEach((t) => t.addEventListener("click", () => {
    state.friendsTab = t.dataset.ftab;
    document.querySelectorAll(".f-tab").forEach((x) => x.classList.toggle("active", x === t));
    renderRankedFriends();
  }));
  $("btn-ranked-refresh-online").addEventListener("click", () => { sendIdentify(); checkServerHealth(); });
  $("btn-ranked-add-friend").addEventListener("click", () => openProfileFrom("ranked"));

  // Invite banner
  $("btn-invite-decline").addEventListener("click", () => { $("invite-banner").classList.add("hidden"); state.pendingInvite = null; });
  $("btn-invite-accept").addEventListener("click", async () => {
    const inv = state.pendingInvite;
    $("invite-banner").classList.add("hidden");
    state.pendingInvite = null;
    if (!inv) return;
    if (inv.kind === "party") {
      if (inv.queueMode) state.queueMode = inv.queueMode;
      sendWs({
        type: "party_accept",
        partyId: inv.partyId,
        commanderId: state.settings.commanderId,
        commanderName: state.settings.commanderName,
        avatar: state.settings.avatar,
        frame: state.settings.avatarFrame,
      });
      navigateTo("ranked");
    } else if (inv.kind === "friend" && inv.from) {
      sendWs({ type: "friend_accept", targetId: inv.from.id });
    }
  });

  // Custom screen
  $("btn-custom-back").addEventListener("click", () => navigateTo("casual-modes"));
  document.querySelectorAll("#create-battle-mode .rule-btn").forEach((btn) => btn.addEventListener("click", () => {
    document.querySelectorAll("#create-battle-mode .rule-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.createBattleMode = btn.dataset.bmode === "commander" ? "commander" : "normal";
    sfx.play("pick");
  }));
  $("btn-battle-join").addEventListener("click", () => joinRoomByCode($("battle-join-code").value));
  $("battle-join-code").addEventListener("keydown", (e) => { if (e.key === "Enter") joinRoomByCode($("battle-join-code").value); });
  $("btn-battle-join-modal").addEventListener("click", () => openModal("join-code-modal"));
  $("btn-battle-bot-settings").addEventListener("click", () => openBotStudioFrom("custom"));
  $("btn-battle-open-armory").addEventListener("click", () => openArmoryFrom("custom"));
  $("btn-battle-add-bot").addEventListener("click", async () => addBotFromPath(await api.pickBotFolder()));
  $("btn-battle-create").addEventListener("click", createCustomRoom);

  document.querySelectorAll("#map-thumb-grid .map-thumb").forEach((btn) => btn.addEventListener("click", () => {
    document.querySelectorAll("#map-thumb-grid .map-thumb").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.createMap = btn.dataset.map;
    sfx.play("pick");
    setBackdrop(state.createMap);
    renderCustomShield();
  }));
  document.querySelectorAll("#create-map-size .rule-btn").forEach((btn) => btn.addEventListener("click", () => {
    document.querySelectorAll("#create-map-size .rule-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.createMapSize = btn.dataset.msize === "default" ? "default" : "large";
    sfx.play("pick");
    renderCustomShield();
  }));
  document.querySelectorAll("#create-factions .f-pick-btn").forEach((btn) => btn.addEventListener("click", () => {
    document.querySelectorAll("#create-factions .f-pick-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.createFactionCount = Number(btn.dataset.val);
    sfx.play("faction");
    renderCustomShield();
  }));
  $("create-max-bots").addEventListener("input", renderCustomShield);

  // Room screen
  $("btn-leave-room").addEventListener("click", () => {
    sendWs({ type: "leave_room" });
    api.stopAllBots();
    state.room = null;
    navigateTo("home");
  });
  $("btn-copy-code").addEventListener("click", async () => {
    if (!state.room) return;
    await navigator.clipboard.writeText(state.room.code);
    toast(`Đã sao chép mã phòng: ${state.room.code}`, "ok");
  });
  $("room-battle-mode-select").addEventListener("change", () => sendWs({ type: "update_config", battleMode: $("room-battle-mode-select").value }));
  $("room-map-select").addEventListener("change", () => sendWs({ type: "update_config", mapName: $("room-map-select").value }));
  $("room-map-size-select")?.addEventListener("change", () => sendWs({ type: "update_config", mapSize: $("room-map-size-select").value }));
  $("room-faction-count-select").addEventListener("change", () => sendWs({ type: "update_config", factionCount: Number($("room-faction-count-select").value) }));
  $("room-max-bots-input").addEventListener("change", () => sendWs({ type: "update_config", maxBotsPerFaction: Number($("room-max-bots-input").value) }));
  $("btn-room-add-bot").addEventListener("click", async () => addBotFromPath(await api.pickBotFolder()));
  $("btn-room-bot-settings").addEventListener("click", () => openBotStudioFrom("room"));
  $("btn-room-cta").addEventListener("click", () => {
    const me = getMyCommander();
    if (!me) return;
    if (me.isHost) { sfx.play("start"); sendWs({ type: "start_match" }); }
    else sendWs({ type: "set_ready", ready: !me.ready });
  });
  $("chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const val = $("chat-input").value.trim();
    if (!val) return;
    sendWs({ type: "chat", text: val });
    $("chat-input").value = "";
  });

  // Match & Victory
  $("btn-open-spectate").addEventListener("click", async () => {
    if (!state.room) return;
    try {
      const r = await fetch(`${state.settings.serverUrl}/api/botbattle/rooms/${state.room.code}/spectate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commanderId: state.settings.commanderId, playerId: 0 }),
      });
      const data = await r.json();
      if (data.ok && data.joinToken && data.urls?.length) {
        await api.openSpectate({
          joinToken: data.joinToken,
          wsUrl: data.urls[0],
          spectateBaseUrl: state.settings.serverUrl || state.settings.spectateBaseUrl,
        });
      } else await api.openSpectate({ spectateBaseUrl: state.settings.serverUrl || state.settings.spectateBaseUrl });
    } catch {
      await api.openSpectate({ spectateBaseUrl: state.settings.serverUrl || state.settings.spectateBaseUrl });
    }
  });
  $("btn-stop-local-bots").addEventListener("click", async () => { await api.stopAllBots(); toast("Đã dừng bot cục bộ.", ""); });
  $("btn-return-lobby").addEventListener("click", () => {
    const wasMatchmade = state.room?.matchType === "ranked" || state.room?.matchType === "casual";
    sendWs({ type: "return_to_lobby" });
    api.stopAllBots();
    if (wasMatchmade) {
      state.room = null;
      navigateTo("ranked");
    }
  });

  // Commander / Unified Battlefield Viewer actions + Resign confirmation
  $("btn-cmd-spectate").addEventListener("click", () => {
    window.CommanderMap?.toggleSpectateMode();
  });
  const performExitMatch = async ({ resigned = false } = {}) => {
    $("cmd-resign-modal")?.classList.add("hidden");
    const wasMatchmade = state.room?.matchType === "ranked" || state.room?.matchType === "casual";
    const stillPlaying = state.room?.status === "in_match" || state.room?.status === "starting";
    if (state.room) {
      if (stillPlaying && resigned) {
        sendWs({ type: "resign_match" });
        if (wasMatchmade) leaveCurrentParty();
        await api.recordMatchResult({ won: false });
        await reloadRegistry();
      } else if (stillPlaying) {
        sendWs({ type: "leave_room" });
        if (wasMatchmade) leaveCurrentParty();
      } else {
        sendWs({ type: wasMatchmade ? "return_to_lobby" : "leave_room" });
      }
    }
    await api.stopAllBots();
    window.CommanderMap?.close();
    state.room = null;
    if (wasMatchmade) {
      navigateTo(stillPlaying ? (state.queueMode === "ranked_commander" ? "home" : "casual-modes") : "ranked");
    } else {
      navigateTo("home");
    }
  };
  const requestExitMatch = () => {
    const stillPlaying = state.room?.status === "in_match" || state.room?.status === "starting";
    if (stillPlaying) {
      $("cmd-resign-modal")?.classList.remove("hidden");
    } else {
      void performExitMatch({ resigned: false });
    }
  };
  $("btn-cmd-leave").addEventListener("click", requestExitMatch);
  $("btn-match-resign")?.addEventListener("click", requestExitMatch);
  $("btn-cmd-resign-cancel")?.addEventListener("click", () => $("cmd-resign-modal")?.classList.add("hidden"));
  $("btn-cmd-resign-close")?.addEventListener("click", () => $("cmd-resign-modal")?.classList.add("hidden"));
  $("btn-cmd-resign-confirm")?.addEventListener("click", () => void performExitMatch({ resigned: true }));
  $("btn-cmd-victory-exit").addEventListener("click", () => void performExitMatch({ resigned: false }));

  // Armory & Per-Bot Config & Confirmed Delete
  $("btn-armory-back").addEventListener("click", () => navigateTo(state.returnScreen === "room" && !state.room ? "home" : state.returnScreen));
  $("btn-armory-bot-settings").addEventListener("click", () => openBotStudioFrom("armory"));
  $("btn-armory-add-folder").addEventListener("click", async () => addBotFromPath(await api.pickBotFolder()));
  $("btn-add-bot-file").addEventListener("click", async () => addBotFromPath(await api.pickBotFile()));

  document.querySelectorAll("#bc-color-swatches button").forEach((sw) => sw.addEventListener("click", () => {
    state.editingBotColor = sw.dataset.color;
    document.querySelectorAll("#bc-color-swatches button").forEach((x) => x.classList.toggle("active", x === sw));
  }));
  $("btn-bc-save").addEventListener("click", async () => {
    if (!state.editingBotId) return;
    const tm = $("bc-touch-mode").value;
    const hzRaw = $("bc-tick-hz").value.trim();
    const res = await api.updateBotConfig(state.editingBotId, {
      displayName: $("bc-display-name").value.trim(),
      color: state.editingBotColor,
      touchMove: tm === "touch" ? true : tm === "wasd" ? false : null,
      tickHz: hzRaw ? Number(hzRaw) : null,
      extraArgs: $("bc-extra-args").value.trim(),
    });
    if (res.ok) {
      await reloadRegistry();
      closeModal("bot-config-modal");
      toast("Đã lưu cấu hình bot!", "ok");
    }
  });
  $("btn-bc-refresh").addEventListener("click", async () => {
    if (!state.editingBotId) return;
    closeModal("bot-config-modal");
    resetProbeSteps();
    $("validator-modal").classList.remove("hidden");
    const res = await api.revalidateBot(state.editingBotId);
    $("validator-modal").classList.add("hidden");
    if (res.ok) { await reloadRegistry(); toast("Bot tương thích hoàn hảo!", "ok"); }
    else showIncompatibleModal(res.validation);
  });
  $("btn-bc-delete").addEventListener("click", () => {
    const bot = state.bots.find((b) => b.id === state.editingBotId);
    if (!bot) return;
    state.deletingBotId = bot.id;
    $("confirm-delete-text").textContent = `Bạn chắc chắn muốn xóa bot "${botDisplayName(bot)}" khỏi kho?`;
    closeModal("bot-config-modal");
    openModal("confirm-delete-modal");
  });
  $("btn-confirm-delete-yes").addEventListener("click", async () => {
    if (!state.deletingBotId) return;
    await api.removeBot(state.deletingBotId);
    state.deletingBotId = null;
    closeModal("confirm-delete-modal");
    await reloadRegistry();
    toast("Đã xóa bot khỏi kho.", "");
  });

  // Full-Screen Bot Studio events
  $("btn-studio-back").addEventListener("click", () => navigateTo(state.returnScreen === "room" && !state.room ? "home" : state.returnScreen));
  $("bs-preset-name").addEventListener("input", () => {
    const cur = state.draftPresets.find((p) => p.id === state.editingPresetId);
    if (cur) cur.name = $("bs-preset-name").value.slice(0, 24) || "Đội hình";
    document.querySelectorAll("#bs-preset-tabs .preset-btn").forEach((b) => {
      if (b.dataset.pid === state.editingPresetId) b.textContent = cur.name;
    });
  });
  $("btn-studio-even").addEventListener("click", () => {
    const cur = state.draftPresets.find((p) => p.id === state.editingPresetId);
    if (!cur || !state.bots.length) return;
    cur.shares = state.bots.map((b) => ({ botId: b.id, weight: 20 }));
    sfx.play("pick");
    renderBotStudio();
  });
  $("btn-studio-clear").addEventListener("click", () => {
    const cur = state.draftPresets.find((p) => p.id === state.editingPresetId);
    if (!cur) return;
    cur.shares = [];
    sfx.play("click");
    renderBotStudio();
  });
  document.querySelectorAll("#bs-perf-profiles .perf-chip").forEach((c) => c.addEventListener("click", () => {
    sfx.play("pick");
    if (c.dataset.profile === "smooth") {
      $("bs-tick-hz").value = "20"; $("bs-ram-mb").value = "224"; $("bs-stagger-ms").value = "160";
    } else if (c.dataset.profile === "balanced") {
      $("bs-tick-hz").value = "25"; $("bs-ram-mb").value = "256"; $("bs-stagger-ms").value = "120";
    } else {
      $("bs-tick-hz").value = "33"; $("bs-ram-mb").value = "320"; $("bs-stagger-ms").value = "80";
    }
    updateStudioEngineUI();
  }));
  document.querySelectorAll("#bs-move-tiles .move-tile").forEach((t) => t.addEventListener("click", () => {
    sfx.play("click");
    state.studioMoveMode = t.dataset.move;
    updateStudioEngineUI();
  }));
  ["bs-tick-hz", "bs-stagger-ms", "bs-ram-mb"].forEach((id) => $(id).addEventListener("input", updateStudioEngineUI));
  $("btn-save-bot-settings").addEventListener("click", async () => {
    await api.saveSettings({
      botRuntime: {
        defaultTickHz: Number($("bs-tick-hz").value),
        launchStaggerMs: Number($("bs-stagger-ms").value),
        nodeMaxRamMb: Number($("bs-ram-mb").value),
        defaultTouchMove: state.studioMoveMode === "touch",
      },
    });
    await api.savePresets(state.draftPresets, state.editingPresetId);
    await reloadRegistry();
    toast("Đã lưu toàn bộ thiết lập Bot & Đội hình!", "ok");
    navigateTo(state.returnScreen === "room" && !state.room ? "home" : state.returnScreen);
  });

  // Squad picker modal
  $("btn-close-picker").addEventListener("click", () => closeModal("bot-picker-modal"));
  $("btn-picker-even").addEventListener("click", () => {
    if (!state.bots.length) return;
    const base = Math.floor(state.pickerMaxAllowed / state.bots.length);
    let rem = state.pickerMaxAllowed - base * state.bots.length;
    for (const b of state.bots) {
      state.pickerCounts[b.id] = base + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
    }
    sfx.play("pick");
    renderPickerList();
  });
  $("btn-picker-clear").addEventListener("click", () => {
    for (const b of state.bots) state.pickerCounts[b.id] = 0;
    sfx.play("click");
    renderPickerList();
  });
  $("btn-picker-add-bot").addEventListener("click", async () => {
    $("bot-picker-modal").classList.add("hidden");
    state.pickerReopenAfterAdd = true;
    await addBotFromPath(await api.pickBotFolder());
  });
  $("btn-confirm-picker").addEventListener("click", () => {
    const bots = state.bots.map((b) => ({
      id: b.id,
      label: botDisplayName(b),
      count: state.pickerCounts[b.id] || 0,
      botRole: b.botRole || "rl",
    })).filter((x) => x.count > 0);
    if (state.pickerMode === "ranked") {
      const sum = bots.reduce((s, x) => s + x.count, 0);
      if (sum !== state.pickerMaxAllowed) return toast(`Đấu Hạng yêu cầu chọn đủ đúng ${state.pickerMaxAllowed} bot!`, "err");
      sendWs({ type: "party_set_bots", bots });
    } else {
      sendWs({ type: "set_bots", bots });
    }
    sfx.play("ready");
    $("bot-picker-modal").classList.add("hidden");
  });

  // Profile screen
  $("btn-profile-back").addEventListener("click", () => navigateTo(state.returnScreen === "room" && !state.room ? "home" : state.returnScreen));
  document.querySelectorAll(".p-tab").forEach((b) => b.addEventListener("click", () => {
    sfx.play("click");
    document.querySelectorAll(".p-tab").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".p-tab-pane").forEach((p) => p.classList.toggle("active", p.id === `ptab-${b.dataset.ptab}`));
  }));
  $("btn-copy-commander-id").addEventListener("click", async () => {
    await navigator.clipboard.writeText(state.settings.commanderId);
    toast("Đã sao chép ID Chỉ huy!", "ok");
  });
  document.querySelectorAll("#frame-swatches .frame-swatch").forEach((sw) => sw.addEventListener("click", () => {
    state.profileFrame = sw.dataset.frame;
    $("prof-avt-frame").className = `avt-frame avt-xl frame-${state.profileFrame}`;
    document.querySelectorAll("#frame-swatches .frame-swatch").forEach((x) => x.classList.toggle("active", x === sw));
  }));
  $("btn-pick-avatar-file").addEventListener("click", async () => {
    const res = await api.pickAvatarImage();
    if (!res.ok) return res.error ? toast(res.error, "err") : null;
    state.settings = await api.saveSettings({ avatar: res.dataUrl });
    renderProfileScreen();
    updateProfileAndBadges();
    sendIdentify();
    toast("Đã cập nhật ảnh đại diện!", "ok");
  });
  $("btn-cycle-avatar").addEventListener("click", async () => {
    const idx = PRESET_AVATARS.findIndex((p) => p.key === state.settings.avatar);
    const next = PRESET_AVATARS[(idx + 1) % PRESET_AVATARS.length].key;
    state.settings = await api.saveSettings({ avatar: next });
    renderProfileScreen();
    updateProfileAndBadges();
    sendIdentify();
  });
  $("btn-save-profile").addEventListener("click", async () => {
    state.settings = await api.saveSettings({
      commanderName: $("prof-name-input").value,
      bio: $("prof-bio-input").value,
      avatarFrame: state.profileFrame,
    });
    updateProfileAndBadges();
    sendIdentify();
    toast("Đã lưu Hồ Sơ Chỉ Huy!", "ok");
  });
  $("btn-prof-add-friend").addEventListener("click", async () => {
    const id = $("prof-friend-id-input").value.trim();
    const name = $("prof-friend-name-input").value.trim();
    const res = await api.addFriend({ id, name: name || undefined });
    if (!res.ok) return toast(res.error, "err");
    $("prof-friend-id-input").value = "";
    $("prof-friend-name-input").value = "";
    await reloadRegistry();
    renderProfileFriends();
    sendWs({ type: "friend_request", targetId: id });
    toast("Đã thêm vào danh sách bạn bè!", "ok");
  });

  // Join modal
  $("btn-join-code").addEventListener("click", () => joinRoomByCode($("join-code-input").value));
  $("join-code-input").addEventListener("keydown", (e) => { if (e.key === "Enter") joinRoomByCode($("join-code-input").value); });

  // Incompatible modal
  $("btn-guide-open-doc").addEventListener("click", () => api.openContractDoc());
  $("btn-close-incompat").addEventListener("click", () => closeModal("incompatible-modal"));
  $("btn-copy-manifest").addEventListener("click", async () => {
    if (!state.lastManifestTemplate) return;
    await navigator.clipboard.writeText(state.lastManifestTemplate);
    toast("Đã sao chép mẫu botbattle.json!", "ok");
  });

  // IPC Subscriptions
  api.onBotLog((entry) => { if (state.room) appendChatLine(`[Bot] ${entry.msg}`, entry.level === "info"); });
  api.onBotStatus((st) => {
    state.localBotStatus = st;
    if (state.room?.status === "in_match") renderMatchOverlay();
    const obsEl = $("cmd-observer-bot-status");
    if (obsEl) {
      obsEl.textContent = `Chế độ Quan Sát · Bot cục bộ: ${st.running || 0} đang chạy / ${st.total || 0} đã phóng`;
    }
  });
  api.onValidatorProgress(({ step }) => {
    const idx = PROBE_ORDER.indexOf(step);
    document.querySelectorAll(".probe-step").forEach((el) => {
      const i = PROBE_ORDER.indexOf(el.dataset.step);
      el.classList.toggle("done", i < idx);
      el.classList.toggle("active", i === idx);
    });
  });
}

(async function init() {
  sfx.init();
  syncAudioUI();
  initParallaxAndParticles();
  window.CommanderMap?.init({
    sendWs: (payload) => sendWs(payload),
    onPhaseChange: async (phase) => {
      await api.sendCommanderPhase(phase);
      if (phase === "combat") {
        sfx.play("start");
        toast("KHAI CHIẾN! Sương mù chiến tranh đã kích hoạt.", "ok");
      }
    },
    onIssueOrder: async ({ unitIds, order, unitOrders }) => {
      sfx.play("click");
      // 1. Instant local delivery (<1ms stdin NDJSON to running bots)
      await api.sendCommanderOrder({ unitIds, order, unitOrders });
      // 2. Server sync so teammates see movement arrows & individual formation targets
      sendWs({ type: "commander_order", botUnitIds: unitIds, order, unitOrders });
    },
    onRequestSpectate: async (playerId = 0) => {
      if (!state.room) return { ok: false, error: "no_room" };
      try {
        const base = String(state.settings.serverUrl || "http://127.0.0.1:8000").replace(/\/+$/, "");
        const r = await fetch(`${base}/api/botbattle/rooms/${state.room.code}/spectate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            commanderId: state.settings.commanderId,
            playerId: Number(playerId || 0),
          }),
        });
        const data = await r.json();
        if (!data?.ok || !data?.joinToken || !data?.urls?.length) {
          return { ok: false, error: data?.error || "spectate_failed" };
        }
        return {
          ok: true,
          joinToken: data.joinToken,
          wsUrl: data.urls[0],
          playerId: data.playerId || playerId,
          embedBaseUrl: base,
        };
      } catch (err) {
        return { ok: false, error: err?.message || "network_error" };
      }
    },
    onToast: (msg, kind = "") => toast(msg, kind),
    onSelectSfx: () => sfx.play("pick"),
    onPingSfx: () => sfx.play("ready"),
  });
  bindEvents();
  renderCustomShield();
  await reloadRegistry();
  await checkServerHealth();
  setInterval(() => {
    if (state.screen === "home" || state.screen === "custom") {
      checkServerHealth();
    } else if (state.serverOnline && !state.presenceWs && (state.screen === "ranked" || state.screen === "room")) {
      connectPresenceSocket();
    }
  }, 6000);
})();
