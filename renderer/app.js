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
  queueMode: "ranked_war_general",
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
  matchCheck: null,
  matchCheckRaf: null,
  matchCheckLastSec: -1,
  draft: null,
  draftRoomCode: "",
  draftCounts: {},
  draftTimerInterval: null,
  draftSyncDebounce: null,
  draftAutoLocked: false,
  draftLastTickSec: -1,
  vsReveal: null,
  vsTimerInterval: null,
  surrenderVote: null,
  surrenderVoteTimer: null,
  postMatch: null,
  postMatchTab: "factions",
  lastOutcomeGameId: "",
  outcomeCinematic: { active: false, canContinue: false, timers: [] },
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
    renderCornerArmoryPills();
  } else if (target === "draft" && state.draft) {
    setBackdrop(state.draft.mapName);
    renderDraftScreen();
  } else if (target === "vs-reveal" && state.vsReveal) {
    setBackdrop(state.vsReveal.mapName);
  } else if (target === "post-match") {
    setBackdrop(state.postMatch?.room?.mapName || "faction");
    renderPostMatchHub();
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
  renderCornerArmoryPills();
}

function renderCornerArmoryPills() {
  const count = state.bots.length;
  const chipsHtml = count > 0
    ? state.bots.slice(0, 3).map((b) => `<span class="cap-chip">${escapeHtml(botDisplayName(b))}</span>`).join("") +
      (count > 3 ? `<span class="cap-chip">+${count - 3}</span>` : "")
    : `<span class="cap-chip empty">Chưa có bot</span>`;
  for (const prefix of ["ranked", "room"]) {
    const cntEl = $(`${prefix}-armory-count`);
    const chEl = $(`${prefix}-armory-chips`);
    if (cntEl) cntEl.textContent = String(count);
    if (chEl) chEl.innerHTML = chipsHtml;
  }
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

let presenceReconnectTimer = null;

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
  if (presenceReconnectTimer) {
    clearTimeout(presenceReconnectTimer);
    presenceReconnectTimer = null;
  }
  state.presenceWsUrl = targetUrl;
  const ws = new WebSocket(targetUrl);
  state.presenceWs = ws;

  ws.addEventListener("open", () => {
    if (presenceReconnectTimer) {
      clearTimeout(presenceReconnectTimer);
      presenceReconnectTimer = null;
    }
    sendIdentify();
    if (state.room && state.screen === "commander-battle") {
      sendWs({
        type: "reattach_room",
        roomCode: state.room.code,
        commanderId: state.settings.commanderId,
      });
    } else if (state.room && state.screen === "room") {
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
          : msg.queueMode === "casual_war_general"
            ? "Đấu Thường War General"
            : msg.queueMode === "casual_commander"
              ? "Đấu Thường Commander"
              : "Đấu Hạng War General";
        showInviteBanner("Lời mời tổ đội", `Từ ${msg.from?.name || "Chỉ huy"} · ${modeLbl}`, {
          kind: "party",
          partyId: msg.partyId,
          queueMode: msg.queueMode || "ranked_war_general",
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
      case "match_check_start":
        openMatchCheck(msg);
        break;
      case "match_check_update":
        updateMatchCheck(msg);
        break;
      case "match_check_cancelled":
        closeMatchCheck();
        if (msg.requeued) {
          toast(
            msg.reason === "timeout"
              ? "Đối thủ hết giờ xác nhận — đã đưa bạn về đầu hàng chờ!"
              : "Có người từ chối — đã đưa bạn về đầu hàng chờ!",
            "",
          );
        } else if (msg.reason === "timeout") {
          toast("Đã hết 10 giây xác nhận trận đấu.", "err");
        } else if (msg.reason === "declined") {
          toast("Đã hủy trận đấu.", "");
        }
        break;
      case "draft_state":
        closeMatchCheck();
        openOrUpdateDraft(msg.draft);
        break;
      case "draft_chat":
        appendDraftChatLine(`[${msg.from}]: ${msg.text}`);
        break;
      case "draft_reveal":
        closeMatchCheck();
        stopDraftTimer();
        openVsReveal(msg);
        break;
      case "draft_cancelled":
        stopDraftTimer();
        closeVsReveal();
        state.draft = null;
        state.draftRoomCode = "";
        if (msg.reason === "player_left") {
          toast("Có chỉ huy rời khỏi khâu chọn quân — trận đã hủy.", "err");
        } else if (msg.reason === "draft_timeout") {
          toast("Hết thời gian chọn quân — vẫn còn người chưa chọn bot.", "err");
        } else {
          toast(`Khâu chọn quân bị hủy (${msg.reason}).`, "err");
        }
        if (msg.returnTo === "room" && state.room) {
          navigateTo("room");
          renderRoom();
        } else {
          state.room = null;
          navigateTo("ranked");
        }
        break;
      case "match_found": {
        closeMatchCheck();
        stopDraftTimer();
        closeVsReveal();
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
          keybinds: state.settings.keybinds || null,
        });
        break;
      }
      case "room_state": {
        const prevMap = state.room?.mapName;
        state.room = msg.room;
        if (state.screen === "room" && msg.room.mapName !== prevMap) setBackdrop(msg.room.mapName);
        if (state.screen === "commander-battle" && window.CommanderMap) {
          window.CommanderMap.room = state.room;
        } else if (state.screen === "draft" || state.screen === "vs-reveal" || state.screen === "post-match" || state.outcomeCinematic.active) {
          // Draft, VS Reveal, Cinematic & Post-Match Hub manage their own rendering
        } else {
          renderRoom();
        }
        break;
      }
      case "chat":
        appendChatLine(`[${msg.from}]: ${msg.text}`);
        break;
      case "match_start": {
        closeMatchCheck();
        stopDraftTimer();
        closeVsReveal();
        state.draft = null;
        state.draftRoomCode = "";
        if (msg.room) state.room = msg.room;
        sfx.play("start");
        const bMode = msg.battleMode || state.room?.battleMode || "normal";
        const isTactical = bMode === "commander" || bMode === "war_general";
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
            viewOnly: !isTactical,
            generalToken: msg.generalToken || null,
            wsUrl: msg.urls?.[0] || "",
            embedBaseUrl: state.settings.spectateBaseUrl || state.settings.serverUrl,
            commanderName: state.settings.commanderName || "Chỉ huy",
            keybinds: state.settings.keybinds || null,
          });
        }
        appendChatLine(`Khai chiến! Đang phóng ${msg.tokens.length} bot cục bộ...`, true);
        if (msg.tokens?.length > 0) {
          const launchRes = await api.launchMatchBots({
            urls: msg.urls,
            tokens: msg.tokens,
            battleMode: isTactical ? "commander" : "normal",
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
        if (Array.isArray(msg.unitOrders) && msg.unitOrders.length > 0) {
          await api.sendCommanderOrder({ unitOrders: msg.unitOrders });
        } else if (msg.order && msg.botUnitIds?.length) {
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
      case "match_over": {
        await api.stopAllBots();
        const me = getMyCommander();
        const myFactionId = me?.factionId || 0;
        const winId = Number(msg.winningTeamId || 0);
        const won = Boolean(myFactionId && winId && myFactionId === winId);
        const isLoss = Boolean(myFactionId && winId && myFactionId !== winId);
        const roomSnap = state.room ? JSON.parse(JSON.stringify(state.room)) : null;
        const gid = roomSnap?.match?.gameId || `${msg.roomCode || ""}_${Date.now()}`;
        if (state.lastOutcomeGameId && state.lastOutcomeGameId === gid) {
          break;
        }
        state.lastOutcomeGameId = gid;

        await api.recordMatchResult({ won });
        await reloadRegistry();

        const durationSec = Number(
          msg.durationSec
          || msg.matchSummary?.durationSec
          || roomSnap?.match?.timeRunning
          || 0,
        );
        const factionStats = Array.isArray(msg.factionStats) ? msg.factionStats : (roomSnap?.match?.factionStats || []);
        const livingPlayers = Array.isArray(msg.livingPlayers) ? msg.livingPlayers : (roomSnap?.match?.livingPlayers || []);
        const matchSummary = msg.matchSummary || null;
        const meta = {
          myFactionId,
          myCommanderId: state.settings.commanderId,
          endReason: msg.endReason || "",
          fallenGeneralFactionId: msg.fallenGeneralFactionId || 0,
        };

        if (state.room) {
          state.room.status = "finished";
          state.room.match = {
            ...(state.room.match || {}),
            over: true,
            winningTeamId: winId,
            endReason: msg.endReason || "",
            fallenGeneralFactionId: msg.fallenGeneralFactionId || 0,
            factionStats,
            livingPlayers,
            matchSummary,
          };
        }

        state.postMatch = {
          gameId: gid,
          room: roomSnap,
          roomCode: msg.roomCode || roomSnap?.code || "",
          matchType: roomSnap?.matchType || "custom",
          battleMode: matchSummary?.battleMode || roomSnap?.battleMode || "normal",
          mapName: matchSummary?.mapName || roomSnap?.mapName || "main",
          winningTeamId: winId,
          factionStats,
          livingPlayers,
          matchSummary,
          durationSec,
          myFactionId,
          myCommanderId: state.settings.commanderId,
          won,
          isLoss,
          meta,
        };
        state.postMatchTab = "factions";
        startOutcomeCinematic(state.postMatch);
        break;
      }
      case "kicked":
        toast("Bạn đã bị chủ phòng mời ra.", "err");
        state.room = null;
        navigateTo("home");
        break;
      case "surrender_vote_update":
        openOrUpdateSurrenderVote(msg);
        break;
      case "surrender_vote_result":
        closeSurrenderVote();
        if (msg.passed) {
          toast(`Biểu quyết đầu hàng thông qua (${msg.yesCount}/${msg.total})!`, "");
        } else if (msg.reason === "timeout") {
          toast(`Hết giờ bỏ phiếu đầu hàng (${msg.yesCount}/${msg.required} cần thiết).`, "");
        } else {
          toast(`Đồng đội đã từ chối đầu hàng (${msg.yesCount}/${msg.required} cần thiết).`, "");
        }
        break;
      case "faction_surrendered": {
        closeSurrenderVote();
        $("cmd-resign-modal")?.classList.add("hidden");
        await api.stopAllBots();
        window.CommanderMap?.close();
        await api.recordMatchResult({ won: false });
        await reloadRegistry();
        toast("Phe bạn đã đầu hàng — toàn bộ bot đã rút khỏi trận!", "");
        if (msg.returnTo === "room") {
          if (msg.room) state.room = msg.room;
          navigateTo("room");
          renderRoom();
        } else {
          state.room = null;
          navigateTo("ranked");
          renderRankedScreen();
        }
        break;
      }
      case "error": {
        const errMap = {
          room_not_found: "Không tìm thấy phòng đấu.",
          host_only: "Chỉ chủ phòng mới thực hiện được thao tác này.",
          leader_only: "Chỉ đội trưởng mới bắt đầu tìm trận được.",
          faction_bot_cap_exceeded: `Vượt giới hạn bot của phe (tối đa ${msg.maxAllowed ?? 0}).`,
          need_at_least_two_factions_with_bots: "Cần ít nhất 2 phe có bot để bắt đầu.",
          need_at_least_two_factions: "Cần ít nhất 2 phe có người chơi để bắt đầu.",
          need_at_least_one_bot: "Hãy chọn ít nhất 1 bot trước khi khóa đội hình.",
          already_locked: "Đội hình của bạn đã được khóa.",
          not_in_draft: "Phòng hiện không ở khâu chọn quân.",
          check_not_found: "Lượt xác nhận trận đấu đã hết hạn.",
          commanders_not_ready: "Vẫn còn người chơi chưa Sẵn sàng.",
          members_not_ready: "Vẫn còn đồng đội chưa Sẵn sàng.",
          incomplete_bot_squad: `Hãy chọn đủ đúng ${msg.required ?? ""} bot theo quota để khóa đội hình.`.trim(),
          party_full: "Tổ đội đã đủ 5 người.",
          match_in_progress: "Trận đấu đang diễn ra.",
          surrender_cooldown: `Cần chờ ${msg.remainingSec ?? 120}s nữa mới có thể mở bỏ phiếu đầu hàng lại.`,
          surrender_vote_active: "Phe bạn đang có một cuộc bỏ phiếu đầu hàng.",
          already_surrendered: "Phe bạn đã đầu hàng rồi.",
          teammate_in_match: "Đồng đội vẫn đang trong trận đấu — hãy chờ đồng đội xong trận.",
        };
        toast(errMap[msg.error] || `Lỗi: ${msg.error}`, "err");
        break;
      }
    }
  });

  ws.addEventListener("close", () => {
    if (state.presenceWs === ws) {
      state.presenceWs = null;
      if (state.screen !== "commander-battle") {
        state.party = null;
        syncQueueTimer();
        if (state.screen === "ranked") renderRankedScreen();
      }
      if (state.serverOnline && !presenceReconnectTimer) {
        presenceReconnectTimer = setTimeout(() => {
          presenceReconnectTimer = null;
          if (state.serverOnline && !state.presenceWs) {
            connectPresenceSocket();
          }
        }, 1500);
      }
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
  if (state.queueMode === "casual_war_general") {
    eb.textContent = "ĐẤU THƯỜNG · 60 BOT + CHỦ TƯỚNG";
    ttl.textContent = "WAR GENERAL";
  } else if (state.queueMode === "casual_commander") {
    eb.textContent = "ĐẤU THƯỜNG · 60 VS 60 RTS";
    ttl.textContent = "COMMANDER";
  } else if (state.queueMode === "casual_normal") {
    eb.textContent = "ĐẤU THƯỜNG · AUTO AI 60 VS 60";
    ttl.textContent = "NORMAL BATTLE";
  } else {
    eb.textContent = "CHẾ ĐỘ CHÍNH THỨC · 60 BOT + CHỦ TƯỚNG";
    ttl.textContent = "ĐẤU HẠNG — WAR GENERAL";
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
      cells.push(`
        <div class="party-slot occupied ${isMe ? "me" : ""}">
          <div class="avt-frame frame-${escapeHtml(m.frame || "gold")}" style="width:74px;height:74px;">
            <div class="commander-avatar">${renderAvatarHtml(m.avatar, m.name)}</div>
          </div>
          ${m.inMatch ? `<div class="badge-playing">● ĐANG CHƠI</div>` : ""}
          <div class="slot-name">${escapeHtml(m.name)} ${isMe ? "(Bạn)" : ""}</div>
          <div>${m.isLeader ? `<span class="badge-host">ĐỘI TRƯỞNG</span>` : m.ready ? `<span class="badge-ready">SẴN SÀNG</span>` : `<span class="badge-wait">ĐANG CHỜ</span>`}</div>
          <div class="slot-quota-tag">${quota} BOT</div>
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
  } else if (state.party?.anyMemberInMatch && me?.isLeader) {
    findBtn.textContent = "ĐỒNG ĐỘI ĐANG CHƠI";
    findBtn.disabled = true;
    $("ranked-cta-note").textContent = "Chờ đồng đội hoàn thành trận đấu để tìm trận tiếp";
  } else if (me?.isLeader) {
    findBtn.textContent = "TÌM TRẬN";
    findBtn.disabled = false;
    $("ranked-cta-note").textContent = "Tìm xong sẽ vào Khâu Chọn Quân (45s)";
  } else {
    findBtn.textContent = me?.ready ? "HỦY SẴN SÀNG" : "SẴN SÀNG";
    findBtn.disabled = false;
    $("ranked-cta-note").textContent = me?.ready ? "Chờ đội trưởng bấm Tìm trận" : "Bấm Sẵn sàng để vào hàng chờ";
  }

  renderCornerArmoryPills();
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
  $("room-meta-display").textContent = `${modeLabel} · ${MAP_LABELS[r.mapName] || r.mapName} (${MAP_SIZE_LABELS[r.mapSize || "large"]}) · ${r.factionCount} PHE · MAX ${r.maxBotsPerFaction} BOT/PHE`;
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
      cta.disabled = r.status === "in_match" || r.status === "starting" || r.status === "drafting" || r.status === "revealing";
      note.textContent = `${r.playerCount} chỉ huy · Vào Khâu Chọn Quân (45s) sau khi bấm`;
    } else {
      cta.classList.remove("gold");
      cta.disabled = r.status === "in_match" || r.status === "drafting" || r.status === "revealing";
      cta.textContent = me.ready ? "HỦY SẴN SÀNG" : "SẴN SÀNG";
      note.textContent = me.ready ? "Chờ chủ phòng mở Khâu Chọn Quân" : "Bấm Sẵn sàng để tham gia";
    }
  }

  const grid = $("factions-grid");
  grid.innerHTML = r.factions.map((f, idx) => {
    const inThisFaction = me?.factionId === f.id;
    const commandersHtml = f.commanders.length
      ? f.commanders.map((c) => {
        const isMe = c.id === state.settings.commanderId;
        return `
          <div class="cmd-node ${isMe ? "me" : ""}">
            <div class="cmd-head">
              <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                <div class="avt-frame frame-${escapeHtml(c.frame || "gold")}" style="width:30px;height:30px;padding:2px;flex-shrink:0;">
                  <div class="commander-avatar" style="font-size:12px;">${renderAvatarHtml(c.avatar, c.name)}</div>
                </div>
                <div style="display:flex;flex-direction:column;min-width:0;">
                  <span class="cmd-name">${escapeHtml(c.name)} ${isMe ? "(Bạn)" : ""}</span>
                  ${c.inMatch ? `<span class="badge-playing" style="align-self:flex-start;">● ĐANG CHƠI</span>` : ""}
                </div>
              </div>
              <div>
                ${c.isHost ? `<span class="badge-host">CHỦ</span>` : c.ready ? `<span class="badge-ready">SẴN SÀNG</span>` : `<span class="badge-wait">ĐANG CHỜ</span>`}
                ${isHost && !c.isHost ? `<button class="btn-ghost-sm sfx-hover" data-kick="${escapeHtml(c.id)}">×</button>` : ""}
              </div>
            </div>
          </div>`;
      }).join("")
      : `<div class="muted" style="font-size:12px;text-align:center;margin-top:26px;">Chưa có chỉ huy</div>`;
    return `
      <div class="faction-col" style="--f-color:${escapeHtml(f.color)};animation-delay:${idx * 55}ms">
        <div class="faction-head">
          <span class="faction-name">${escapeHtml(f.name)}</span>
          ${!inThisFaction && r.status === "lobby" ? `<button class="btn-ghost-sm sfx-hover" data-switch-faction="${f.id}">Vào phe</button>` : ""}
        </div>
        <div class="faction-cap-text"><span>${f.commanders.length} chỉ huy</span><span>Max ${f.maxBots} bot</span></div>
        <div class="tree-commanders">${commandersHtml}</div>
      </div>`;
  }).join("");

  grid.querySelectorAll("[data-switch-faction]").forEach((btn) => btn.addEventListener("click", () => {
    sfx.play("faction");
    sendWs({ type: "switch_faction", factionId: Number(btn.dataset.switchFaction) });
  }));
  grid.querySelectorAll("[data-kick]").forEach((btn) => btn.addEventListener("click", () => sendWs({ type: "kick_player", targetId: btn.dataset.kick })));

  renderCornerArmoryPills();
  renderMatchOverlay();
  $("victory-modal")?.classList.add("hidden");
}

/* ============================================================
   MATCH FOUND READY CHECK (10s)
   ============================================================ */
function openMatchCheck(msg) {
  closeMatchCheck();
  sfx.play("matchFound");
  const modeLbl = msg.queueMode === "casual_normal"
    ? "NORMAL BATTLE · 60 VS 60"
    : msg.queueMode === "casual_war_general"
      ? "ĐẤU THƯỜNG — WAR GENERAL"
      : msg.queueMode === "casual_commander"
        ? "ĐẤU THƯỜNG — COMMANDER"
        : "ĐẤU HẠNG — WAR GENERAL";
  state.matchCheck = {
    checkId: msg.checkId,
    expiresAt: msg.expiresAt || (Date.now() + 10000),
    durationMs: Math.max(1000, (msg.durationSec || 10) * 1000),
    total: msg.total || 2,
    accepted: msg.accepted || 0,
    myState: "pending",
  };
  state.matchCheckLastSec = -1;
  $("mac-mode-title").textContent = modeLbl;
  $("mac-sub-text").textContent = "Chấp nhận để tiến vào Khâu Chọn Quân (45s)";
  $("btn-mac-accept").disabled = false;
  $("btn-mac-accept").textContent = "CHẤP NHẬN";
  $("btn-mac-decline").disabled = false;
  $("match-accept-modal").classList.remove("hidden");
  renderMatchCheckPips();

  const circumference = 2 * Math.PI * 52;
  const tick = () => {
    if (!state.matchCheck) return;
    const remMs = Math.max(0, state.matchCheck.expiresAt - Date.now());
    const remSec = Math.ceil(remMs / 1000);
    const ratio = Math.max(0, Math.min(1, remMs / state.matchCheck.durationMs));
    $("mac-timer-num").textContent = String(remSec);
    const ring = $("mac-ring-progress");
    ring.style.strokeDashoffset = String(circumference * (1 - ratio));
    ring.classList.toggle("urgent", remSec <= 3);
    if (remSec <= 3 && remSec > 0 && remSec !== state.matchCheckLastSec) {
      state.matchCheckLastSec = remSec;
      sfx.play("tickWarn", true);
    }
    if (remMs > 0) state.matchCheckRaf = requestAnimationFrame(tick);
  };
  state.matchCheckRaf = requestAnimationFrame(tick);
}

function updateMatchCheck(msg) {
  if (!state.matchCheck || state.matchCheck.checkId !== msg.checkId) return;
  state.matchCheck.accepted = msg.accepted ?? state.matchCheck.accepted;
  state.matchCheck.total = msg.total ?? state.matchCheck.total;
  if (msg.myState) state.matchCheck.myState = msg.myState;
  renderMatchCheckPips();
  if (state.matchCheck.myState === "accepted") {
    $("btn-mac-accept").disabled = true;
    $("btn-mac-accept").textContent = `ĐÃ CHẤP NHẬN (${state.matchCheck.accepted}/${state.matchCheck.total})`;
    $("btn-mac-decline").disabled = true;
    $("mac-sub-text").textContent = "Đang chờ các chỉ huy còn lại xác nhận...";
  }
}

function renderMatchCheckPips() {
  if (!state.matchCheck) return;
  const { accepted, total } = state.matchCheck;
  $("mac-pips").innerHTML = Array.from({ length: total }, (_, i) =>
    `<span class="mac-pip ${i < accepted ? "accepted" : ""}"></span>`,
  ).join("");
}

function closeMatchCheck() {
  if (state.matchCheckRaf) {
    cancelAnimationFrame(state.matchCheckRaf);
    state.matchCheckRaf = null;
  }
  state.matchCheck = null;
  $("match-accept-modal")?.classList.add("hidden");
}

/* ============================================================
   CHAMPION SELECT / BLIND PICK DRAFT (45s)
   ============================================================ */
function getMyDraftInfo() {
  if (!state.draft) return { me: null, faction: null, maxAllowed: 0, isExactQuota: false };
  const isExactQuota = state.draft.matchType === "ranked" || state.draft.matchType === "casual";
  for (const f of state.draft.factions || []) {
    const me = (f.commanders || []).find((c) => c.id === state.settings.commanderId);
    if (me) {
      const otherUsed = f.commanders
        .filter((c) => c.id !== me.id)
        .reduce((s, c) => s + (c.botCount || 0), 0);
      const maxAllowed = isExactQuota
        ? (me.draftQuota || RANKED_TEAM_BOTS)
        : Math.max(0, (f.maxBots || state.draft.maxBotsPerFaction || 20) - otherUsed);
      return { me, faction: f, maxAllowed, isExactQuota };
    }
  }
  return { me: null, faction: null, maxAllowed: 0, isExactQuota };
}

function buildDraftBotsPayload() {
  return state.bots
    .map((b) => ({
      id: b.id,
      label: botDisplayName(b),
      count: Math.max(0, Math.floor(Number(state.draftCounts[b.id] || 0))),
      botRole: b.botRole || "rl",
      commanderReady: Boolean(b.commanderReady),
    }))
    .filter((x) => x.count > 0);
}

function buildAutoLockBots(maxAllowed, isExactQuota) {
  let bots = buildDraftBotsPayload();
  const sum = bots.reduce((s, x) => s + x.count, 0);
  if (isExactQuota && sum === maxAllowed) return bots;
  if (!isExactQuota && sum >= 1 && sum <= maxAllowed) return bots;

  if (isExactQuota && sum > 0) {
    const scaled = bots.map((b) => {
      const exact = (b.count / sum) * maxAllowed;
      return { b, floor: Math.floor(exact), rem: exact - Math.floor(exact) };
    });
    let total = scaled.reduce((s, x) => s + x.floor, 0);
    const ord = [...scaled].sort((a, c) => c.rem - a.rem);
    let i = 0;
    while (total < maxAllowed && ord.length > 0) {
      ord[i % ord.length].floor++;
      total++;
      i++;
    }
    return scaled.filter((x) => x.floor > 0).map((x) => ({ ...x.b, count: x.floor }));
  }

  const presetApplied = applyPresetToQuota(Math.max(1, maxAllowed));
  if (presetApplied && presetApplied.length > 0) return presetApplied;
  if (state.bots.length > 0) {
    const b0 = state.bots[0];
    return [{ id: b0.id, label: botDisplayName(b0), count: Math.max(1, maxAllowed), botRole: b0.botRole || "rl", commanderReady: Boolean(b0.commanderReady) }];
  }
  return [];
}

function scheduleDraftSync() {
  if (state.draftSyncDebounce) clearTimeout(state.draftSyncDebounce);
  state.draftSyncDebounce = setTimeout(() => {
    state.draftSyncDebounce = null;
    if (!state.draft || state.draft.status !== "drafting") return;
    const { me } = getMyDraftInfo();
    if (!me || me.draftLocked) return;
    sendWs({ type: "draft_set_bots", bots: buildDraftBotsPayload() });
  }, 90);
}

function stopDraftTimer() {
  if (state.draftTimerInterval) {
    clearInterval(state.draftTimerInterval);
    state.draftTimerInterval = null;
  }
  if (state.draftSyncDebounce) {
    clearTimeout(state.draftSyncDebounce);
    state.draftSyncDebounce = null;
  }
}

function openOrUpdateDraft(draftPayload) {
  if (!draftPayload) return;
  const isNewDraft = draftPayload.code !== state.draftRoomCode;
  state.draft = draftPayload;

  if (isNewDraft) {
    state.draftRoomCode = draftPayload.code;
    state.draftCounts = {};
    state.draftAutoLocked = false;
    state.draftLastTickSec = -1;
    $("draft-chat-feed").innerHTML = "";
    appendDraftChatLine("Khâu Chọn Quân bắt đầu! Chat này chỉ phe ta thấy.", true);
    const { me } = getMyDraftInfo();
    for (const b of state.bots) {
      const ex = me?.bots?.find((x) => x.id === b.id);
      state.draftCounts[b.id] = ex ? ex.count : 0;
    }
    sfx.play("faction");
    setBackdrop(draftPayload.mapName);
    navigateTo("draft");
  }

  if (!state.draftTimerInterval) {
    const updateClock = () => {
      if (!state.draft?.draft?.endsAt) return;
      const totalMs = Math.max(1000, (state.draft.draft.durationSec || 45) * 1000);
      const remMs = Math.max(0, state.draft.draft.endsAt - Date.now());
      const remSec = Math.ceil(remMs / 1000);
      const numEl = $("draft-timer-num");
      const fillEl = $("draft-timer-bar-fill");
      const clusterEl = $("draft-timer-cluster");
      if (numEl) numEl.textContent = String(remSec);
      if (fillEl) fillEl.style.width = `${Math.max(0, Math.min(100, (remMs / totalMs) * 100))}%`;
      if (clusterEl) clusterEl.classList.toggle("urgent", remSec <= 10);

      if (remSec <= 10 && remSec > 0 && remSec !== state.draftLastTickSec) {
        state.draftLastTickSec = remSec;
        sfx.play("tickWarn", remSec <= 4);
      }

      const { me, maxAllowed, isExactQuota } = getMyDraftInfo();
      if (remMs <= 1500 && me && !me.draftLocked && !state.draftAutoLocked) {
        state.draftAutoLocked = true;
        const autoBots = buildAutoLockBots(maxAllowed, isExactQuota);
        if (autoBots.length > 0) {
          for (const b of state.bots) state.draftCounts[b.id] = 0;
          for (const item of autoBots) state.draftCounts[item.id] = item.count;
          sendWs({ type: "draft_lock", bots: autoBots });
          sfx.play("lockIn");
          toast("Hết giờ — đã tự động khóa đội hình mặc định!", "");
          renderDraftCenter();
        }
      }
    };
    updateClock();
    state.draftTimerInterval = setInterval(updateClock, 200);
  }

  renderDraftScreen();
}

function appendDraftChatLine(text, isSys = false) {
  const feed = $("draft-chat-feed");
  if (!feed) return;
  const el = document.createElement("div");
  el.className = `chat-line ${isSys ? "sys" : ""}`;
  el.textContent = text;
  feed.appendChild(el);
  feed.scrollTop = feed.scrollHeight;
}

function renderDraftScreen() {
  if (!state.draft) return;
  const d = state.draft;
  const modeLbl = d.battleMode === "commander" ? "COMMANDER RTS" : "AUTO BATTLE";
  const mapLbl = `${MAP_LABELS[d.mapName] || d.mapName} · ${d.mapSize === "default" ? "MẶC ĐỊNH" : "LARGE 960"}`;
  $("draft-mode-badge").textContent = modeLbl;
  $("draft-map-badge").textContent = mapLbl;
  $("draft-lock-count").textContent = `${d.lockedCommanders || 0} / ${d.totalCommanders || 0} ĐÃ KHÓA`;

  renderDraftAllies();
  renderDraftEnemies();
  renderDraftCenter();
}

function renderDraftAllies() {
  const { faction } = getMyDraftInfo();
  if (!faction) return;
  $("draft-ally-title").textContent = faction.name.toUpperCase();
  $("draft-ally-cap").textContent = `${faction.usedBots} / ${faction.maxBots}`;
  const colorByLabel = new Map(state.bots.map((b, i) => [botDisplayName(b), botColor(b, i)]));

  $("draft-ally-list").innerHTML = faction.commanders.map((c) => {
    const isMe = c.id === state.settings.commanderId;
    const total = c.botCount || 0;
    const ratioHtml = c.bots?.length && total > 0
      ? `<div class="squad-ratio-bar" style="height:6px;">${c.bots.map((b) =>
        `<div class="ratio-seg" style="width:${(b.count / total) * 100}%;background:${colorByLabel.get(b.label) || "#0ac8b9"}"></div>`,
      ).join("")}</div>`
      : "";
    const chipsHtml = c.bots?.length
      ? c.bots.map((b) => `<span class="draft-mini-chip">${escapeHtml(b.label)} ×${b.count}</span>`).join("")
      : `<span class="muted" style="font-size:10px;">Đang chọn quân...</span>`;
    return `
      <div class="draft-roster-card ${isMe ? "me" : ""} ${c.draftLocked ? "locked" : ""}" style="--f-color:${escapeHtml(faction.color)}">
        <div class="draft-rc-top">
          <div class="avt-frame frame-${escapeHtml(c.frame || "gold")}" style="width:38px;height:38px;padding:2px;flex-shrink:0;">
            <div class="commander-avatar" style="font-size:14px;">${renderAvatarHtml(c.avatar, c.name)}</div>
          </div>
          <div class="draft-rc-meta">
            <strong>${escapeHtml(c.name)} ${isMe ? "(Bạn)" : ""}</strong>
            <span>${total} / ${c.draftQuota} BOT</span>
          </div>
          ${c.draftLocked ? `<span class="badge-ready">✓ KHÓA</span>` : `<span class="badge-wait">CHỌN...</span>`}
        </div>
        ${ratioHtml}
        <div class="draft-rc-bots">${chipsHtml}</div>
      </div>`;
  }).join("");
}

function renderDraftEnemies() {
  if (!state.draft) return;
  const others = state.draft.factions.filter((f) => f.id !== state.draft.viewerFactionId);
  $("draft-enemy-title").textContent = others.length > 1 ? `CÁC PHE KHÁC (${others.length})` : (others[0]?.name?.toUpperCase() || "PHE ĐỊCH");
  $("draft-enemy-cap").textContent = "BLIND PICK";

  $("draft-enemy-list").innerHTML = others.map((f) => {
    const header = others.length > 1
      ? `<div class="draft-faction-group-label" style="--f-color:${escapeHtml(f.color)}"><span>${escapeHtml(f.name)}</span><span>${f.commanders.filter((c) => c.draftLocked).length}/${f.commanders.length} khóa</span></div>`
      : "";
    const cards = f.commanders.length
      ? f.commanders.map((c) => `
          <div class="draft-roster-card ${c.draftLocked ? "locked" : ""}" style="--f-color:${escapeHtml(f.color)}">
            <div class="draft-rc-top">
              <div class="avt-frame frame-${escapeHtml(c.frame || "gold")}" style="width:38px;height:38px;padding:2px;flex-shrink:0;">
                <div class="commander-avatar" style="font-size:14px;">${renderAvatarHtml(c.avatar, c.name)}</div>
              </div>
              <div class="draft-rc-meta">
                <strong>${escapeHtml(c.name)}</strong>
                <span>${c.draftLocked ? "Sẵn sàng khai chiến" : "Đang sắp xếp đội hình"}</span>
              </div>
              ${c.draftLocked ? `<span class="badge-ready">✓ KHÓA</span>` : `<span class="badge-wait">...</span>`}
            </div>
            <div class="draft-mystery-pill">Đội hình đang ẩn · Lật bài khi khóa</div>
          </div>`).join("")
      : `<div class="draft-mystery-pill">Trống</div>`;
    return header + cards;
  }).join("");
}

function renderDraftCenter() {
  const { me, maxAllowed, isExactQuota } = getMyDraftInfo();
  const locked = Boolean(me?.draftLocked);
  const sum = state.bots.reduce((s, b) => s + (state.draftCounts[b.id] || 0), 0);
  const rem = Math.max(0, maxAllowed - sum);
  const complete = isExactQuota ? sum === maxAllowed : (sum >= 1 && sum <= maxAllowed);

  const counterEl = $("draft-my-counter");
  counterEl.textContent = `${sum} / ${maxAllowed} BOT`;
  counterEl.classList.toggle("complete", complete);

  $("draft-my-ratio-bar").innerHTML = state.bots.map((b, idx) => {
    const cnt = state.draftCounts[b.id] || 0;
    if (cnt <= 0 || maxAllowed <= 0) return "";
    return `<div class="ratio-seg" style="width:${(cnt / maxAllowed) * 100}%;background:${botColor(b, idx)}"></div>`;
  }).join("");

  $("draft-preset-chips").innerHTML = (state.settings.presets || []).map((p) =>
    `<button type="button" class="btn-ghost-sm sfx-hover" data-draft-preset="${p.id}" ${locked ? "disabled" : ""}>${escapeHtml(p.name)}</button>`,
  ).join("");
  $("draft-preset-chips").querySelectorAll("[data-draft-preset]").forEach((btn) => btn.addEventListener("click", () => {
    if (locked) return;
    const applied = applyPresetToQuota(maxAllowed, btn.dataset.draftPreset);
    if (!applied) return;
    for (const b of state.bots) state.draftCounts[b.id] = 0;
    for (const item of applied) state.draftCounts[item.id] = item.count;
    sfx.play("pick");
    scheduleDraftSync();
    renderDraftCenter();
  }));

  $("btn-draft-even").disabled = locked;
  $("btn-draft-clear").disabled = locked;

  const setDraftCount = (id, rawVal) => {
    if (locked) return;
    const other = Object.entries(state.draftCounts).filter(([k]) => k !== id).reduce((s, [, v]) => s + v, 0);
    const clamped = Math.max(0, Math.min(maxAllowed - other, Math.floor(Number(rawVal) || 0)));
    state.draftCounts[id] = clamped;
    scheduleDraftSync();
    renderDraftCenter();
  };

  const selectedBots = state.bots.map((b, idx) => ({ b, idx, cnt: state.draftCounts[b.id] || 0 })).filter((x) => x.cnt > 0);
  const activeBox = $("draft-active-rows");
  if (!selectedBots.length) {
    activeBox.innerHTML = `<div class="draft-active-empty">Bấm vào thẻ bot bên dưới (hoặc chọn Preset) để đưa quân vào đội hình.</div>`;
  } else {
    activeBox.innerHTML = selectedBots.map(({ b, idx, cnt }) => {
      const col = botColor(b, idx);
      const pct = maxAllowed > 0 ? Math.round((cnt / maxAllowed) * 100) : 0;
      return `
        <div class="draft-active-row" style="--b-color:${escapeHtml(col)}">
          <div class="draft-active-name">
            <span class="studio-mini-emblem" style="width:26px;height:26px;font-size:12px;">${escapeHtml(botDisplayName(b).charAt(0).toUpperCase())}</span>
            <strong>${escapeHtml(botDisplayName(b))}</strong>
            <span class="muted" style="font-size:10px;">${pct}%</span>
          </div>
          <input type="range" class="squad-alloc-slider" min="0" max="${maxAllowed}" value="${cnt}" data-dslider="${b.id}" ${locked ? "disabled" : ""} />
          <div class="squad-alloc-controls">
            <button type="button" class="step-btn" data-dstep="-5" data-bid="${b.id}" ${locked ? "disabled" : ""}>-5</button>
            <button type="button" class="step-btn" data-dstep="-1" data-bid="${b.id}" ${locked ? "disabled" : ""}>-</button>
            <strong style="min-width:26px;text-align:center;color:#fae39c;">${cnt}</strong>
            <button type="button" class="step-btn" data-dstep="1" data-bid="${b.id}" ${locked ? "disabled" : ""}>+</button>
            <button type="button" class="step-btn" data-dstep="5" data-bid="${b.id}" ${locked ? "disabled" : ""}>+5</button>
            <button type="button" class="step-btn max-btn" data-dfill="${b.id}" ${locked ? "disabled" : ""}>Max</button>
          </div>
        </div>`;
    }).join("");
    activeBox.querySelectorAll("[data-dslider]").forEach((sl) => sl.addEventListener("input", () => setDraftCount(sl.dataset.dslider, sl.value)));
    activeBox.querySelectorAll("[data-dstep]").forEach((btn) => btn.addEventListener("click", () => {
      const delta = Number(btn.dataset.dstep);
      sfx.play("counter", delta > 0);
      setDraftCount(btn.dataset.bid, (state.draftCounts[btn.dataset.bid] || 0) + delta);
    }));
    activeBox.querySelectorAll("[data-dfill]").forEach((btn) => btn.addEventListener("click", () => {
      sfx.play("pick");
      setDraftCount(btn.dataset.dfill, maxAllowed);
    }));
  }

  const grid = $("draft-champ-grid");
  if (!state.bots.length) {
    grid.innerHTML = `<div class="draft-active-empty" style="grid-column:1/-1;">Kho bot trống!</div>`;
  } else {
    grid.innerHTML = state.bots.map((b, idx) => {
      const col = botColor(b, idx);
      const cnt = state.draftCounts[b.id] || 0;
      const name = botDisplayName(b);
      return `
        <button type="button" class="draft-champ-card ${cnt > 0 ? "selected" : ""} sfx-hover" style="--b-color:${escapeHtml(col)}" data-pick-champ="${b.id}" ${locked ? "disabled" : ""}>
          ${cnt > 0 ? `<span class="draft-champ-badge-cnt">×${cnt}</span>` : ""}
          <div class="draft-champ-emblem">${escapeHtml(name.charAt(0).toUpperCase())}</div>
          <div class="draft-champ-name">${escapeHtml(name)}</div>
          <div class="bot-hero-tags">
            <span class="lang-badge">${escapeHtml(b.language)}</span>
            <span class="cmd-ready-badge ${b.commanderReady ? "" : "auto"}">${b.commanderReady ? "CMD" : "AUTO"}</span>
          </div>
        </button>`;
    }).join("");
    grid.querySelectorAll("[data-pick-champ]").forEach((card) => card.addEventListener("click", () => {
      if (locked) return;
      const id = card.dataset.pickChamp;
      const cur = state.draftCounts[id] || 0;
      const add = Math.min(rem > 0 ? rem : 0, cur === 0 ? Math.min(10, Math.max(5, Math.ceil(maxAllowed / 4))) : 5);
      if (add <= 0) {
        toast(`Đã đạt giới hạn ${maxAllowed} bot!`, "");
        return;
      }
      sfx.play("pick");
      setDraftCount(id, cur + add);
    }));
  }

  const lockBtn = $("btn-draft-lock");
  const hint = $("draft-lock-hint");
  if (locked) {
    lockBtn.textContent = "✓ ĐÃ KHÓA ĐỘI HÌNH";
    lockBtn.classList.add("is-locked");
    lockBtn.disabled = true;
    hint.textContent = "Đang chờ các chỉ huy còn lại khóa đội hình...";
  } else {
    lockBtn.textContent = "KHÓA ĐỘI HÌNH";
    lockBtn.classList.remove("is-locked");
    lockBtn.disabled = !complete;
    hint.textContent = complete
      ? `Sẵn sàng! (${sum} bot) — Bấm Khóa để chốt đội hình`
      : isExactQuota
        ? `Đấu ghép yêu cầu chọn đủ đúng ${maxAllowed} bot (còn thiếu ${rem})`
        : `Chọn ít nhất 1 bot để khóa (tối đa ${maxAllowed})`;
  }
}

function lockInDraft() {
  const { me, maxAllowed, isExactQuota } = getMyDraftInfo();
  if (!state.draft || !me || me.draftLocked) return;
  const bots = buildDraftBotsPayload();
  const sum = bots.reduce((s, x) => s + x.count, 0);
  if (isExactQuota && sum !== maxAllowed) {
    return toast(`Cần chọn đủ đúng ${maxAllowed} bot trước khi khóa!`, "err");
  }
  if (!isExactQuota && sum < 1) {
    return toast("Hãy chọn ít nhất 1 bot!", "err");
  }
  sfx.play("lockIn");
  state.draftAutoLocked = true;
  sendWs({ type: "draft_lock", bots });
}

/* ============================================================
   VS REVEAL SHOWCASE (3 SECONDS)
   ============================================================ */
function openVsReveal(msg) {
  closeVsReveal();
  const d = msg.draft;
  if (!d) return;
  state.vsReveal = {
    mapName: d.mapName,
    endsAt: Date.now() + (msg.revealDurationMs || 3000),
  };
  sfx.play("reveal");
  setBackdrop(d.mapName);

  const modeLbl = d.battleMode === "commander" ? "COMMANDER RTS" : "AUTO BATTLE";
  const mapLbl = `${MAP_LABELS[d.mapName] || d.mapName} · ${d.mapSize === "default" ? "MẶC ĐỊNH" : "LARGE 960"}`;
  $("vs-mode-banner").textContent = modeLbl;
  $("vs-map-banner").textContent = mapLbl;

  const renderFactionCard = (f) => {
    const totals = new Map();
    for (const c of f.commanders || []) {
      for (const b of c.bots || []) {
        totals.set(b.label, (totals.get(b.label) || 0) + b.count);
      }
    }
    const totalBots = [...totals.values()].reduce((s, v) => s + v, 0);
    const lineupHtml = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([label, cnt]) =>
      `<div class="vs-lineup-row"><span>${escapeHtml(label)}</span><strong>×${cnt}</strong></div>`,
    ).join("") || `<div class="vs-lineup-row"><span>Không có bot</span><strong>×0</strong></div>`;
    const names = (f.commanders || []).map((c) => escapeHtml(c.name)).join(" · ");
    return `
      <div class="vs-faction-card" style="--f-color:${escapeHtml(f.color)}">
        <div class="vs-faction-head">
          <h3>${escapeHtml(f.name)}</h3>
          <span>${totalBots} BOT</span>
        </div>
        <div class="vs-commanders-strip">${names}</div>
        <div class="vs-lineup-list">${lineupHtml}</div>
      </div>`;
  };

  const stage = $("vs-factions-stage");
  if (d.factions.length === 2) {
    stage.className = "vs-factions-stage two-way";
    stage.innerHTML = `${renderFactionCard(d.factions[0])}<div class="vs-emblem">VS</div>${renderFactionCard(d.factions[1])}`;
  } else {
    stage.className = "vs-factions-stage";
    stage.innerHTML = d.factions.map(renderFactionCard).join("");
  }

  navigateTo("vs-reveal");
  const tick = () => {
    if (!state.vsReveal) return;
    const rem = Math.max(0, Math.ceil((state.vsReveal.endsAt - Date.now()) / 1000));
    $("vs-countdown-num").textContent = rem > 0 ? String(rem) : "⚔";
    if (rem <= 0) $("vs-status-text").textContent = "Đang đổ bộ xuống chiến trường...";
  };
  tick();
  state.vsTimerInterval = setInterval(tick, 180);
}

function closeVsReveal() {
  if (state.vsTimerInterval) {
    clearInterval(state.vsTimerInterval);
    state.vsTimerInterval = null;
  }
  state.vsReveal = null;
}

/* ============================================================
   SURRENDER VOTE WIDGET (Team Majority + 120s Cooldown)
   ============================================================ */
function openOrUpdateSurrenderVote(msg) {
  state.surrenderVote = msg;
  const box = $("cmd-surrender-vote");
  if (!box) return;
  box.classList.remove("hidden");
  $("sv-sub").textContent = `${msg.initiatorName || "Đồng đội"} đề xuất đầu hàng (cần ${msg.required}/${msg.total} đồng ý)`;
  $("sv-pips").innerHTML = (msg.votes || []).map((v) =>
    `<span class="sv-pip ${v.vote === "yes" ? "yes" : v.vote === "no" ? "no" : ""}"></span>`,
  ).join("");
  const voted = msg.myVote === "yes" || msg.myVote === "no";
  $("btn-sv-yes").disabled = voted;
  $("btn-sv-no").disabled = voted;

  if (!state.surrenderVoteTimer) {
    const tick = () => {
      const sv = state.surrenderVote;
      if (!sv) return;
      const remMs = Math.max(0, (sv.expiresAt || 0) - Date.now());
      const remSec = Math.ceil(remMs / 1000);
      $("sv-timer").textContent = `${remSec}s`;
      $("sv-bar-fill").style.width = `${Math.max(0, Math.min(100, (remMs / (sv.durationMs || 20000)) * 100))}%`;
    };
    tick();
    state.surrenderVoteTimer = setInterval(tick, 200);
  }
}

function closeSurrenderVote() {
  if (state.surrenderVoteTimer) {
    clearInterval(state.surrenderVoteTimer);
    state.surrenderVoteTimer = null;
  }
  state.surrenderVote = null;
  $("cmd-surrender-vote")?.classList.add("hidden");
}

function renderMatchOverlay() {
  // Unified viewer (#screen-commander-battle) handles live matches; never block waiting room (#screen-room)
  $("match-overlay")?.classList.add("hidden");
}

function renderVictoryModal() {
  if (!state.room?.match) return;
  if (state.postMatch) {
    startOutcomeCinematic(state.postMatch);
  }
}

/* ============================================================
   MOBA CINEMATIC VICTORY / DEFEAT & DEDICATED POST-MATCH HUB
   ============================================================ */
function clearOutcomeTimers() {
  for (const tid of state.outcomeCinematic.timers) {
    clearTimeout(tid);
  }
  state.outcomeCinematic.timers = [];
}

function getEndReasonSubtitle(endReason, isWin, isLoss) {
  if (endReason === "general_fallen") {
    return isWin
      ? "Đã trảm Chủ Tướng đối phương!"
      : isLoss
        ? "Chủ Tướng của bạn đã tử trận!"
        : "Chủ Tướng đã ngã xuống trên chiến trường.";
  }
  if (endReason === "surrender") {
    return isWin ? "Đối phương đã đầu hàng!" : "Phe bạn đã rút lui đầu hàng.";
  }
  return isWin
    ? "Đại quân thống lĩnh toàn bộ chiến trường!"
    : isLoss
      ? "Toàn bộ phòng tuyến đã sụp đổ."
      : "Trận giao tranh đã khép lại.";
}

function fmtMatchDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function battleModeLabel(mode) {
  if (mode === "war_general") return "WAR GENERAL";
  if (mode === "commander") return "COMMANDER";
  if (mode === "custom") return "CUSTOM";
  return "NORMAL BATTLE";
}

function startOutcomeCinematic(snapshot) {
  if (!snapshot) return;
  const overlay = $("outcome-cinematic");
  if (!overlay) {
    window.CommanderMap?.close();
    navigateTo("post-match");
    return;
  }

  clearOutcomeTimers();
  closeSurrenderVote();
  $("cmd-resign-modal")?.classList.add("hidden");
  $("cmd-victory-modal")?.classList.add("hidden");
  $("victory-modal")?.classList.add("hidden");

  // Smoothly dim & blur the live game/battlefield underneath while keeping it visible!
  if (state.screen === "commander-battle" && window.CommanderMap) {
    window.CommanderMap.beginMatchFadeOut();
  }

  const winId = Number(snapshot.winningTeamId || 0);
  const isWin = Boolean(snapshot.won);
  const isLoss = Boolean(snapshot.isLoss);
  const winner = snapshot.room?.factions?.find((f) => f.id === winId);

  const crestEl = $("oc-crest-img");
  const eyebrowEl = $("oc-eyebrow");
  const titleEl = $("oc-title");
  const winnerLineEl = $("oc-winner-line");
  const subEl = $("oc-subtitle");
  const particlesEl = $("oc-particles");

  if (crestEl) {
    crestEl.src = isLoss ? "assets/img/crossed-swords.svg" : "assets/img/crown.svg";
  }
  if (eyebrowEl) {
    eyebrowEl.textContent = battleModeLabel(snapshot.battleMode);
  }
  if (titleEl) {
    titleEl.textContent = isLoss ? "THẤT BẠI" : (isWin ? "CHIẾN THẮNG" : "KẾT THÚC");
  }
  if (winnerLineEl) {
    winnerLineEl.textContent = winner ? `${winner.name.toUpperCase()} CHIẾN THẮNG` : "TRẬN ĐẤU KẾT THÚC";
    winnerLineEl.style.color = winner ? winner.color : "#fae39c";
  }
  if (subEl) {
    subEl.textContent = getEndReasonSubtitle(snapshot.meta?.endReason, isWin, isLoss);
  }
  if (particlesEl) {
    const colors = isLoss
      ? ["#ef4444", "#b91c1c", "#94a3b8", "#7f1d1d"]
      : ["#fae39c", "#fbbf24", "#4ef2e4", "#ffffff"];
    const count = isLoss ? 22 : 30;
    particlesEl.innerHTML = Array.from({ length: count }, (_, i) => {
      const left = ((i * 37) + 7) % 100;
      const size = (isLoss ? 2.5 : 3) + (i % 4) * 1.8;
      const dur = (isLoss ? 4.4 : 3.4) + (i % 5) * 0.85;
      const delay = (i * 0.19) % 3.2;
      const col = colors[i % colors.length];
      const dx = ((i % 2 === 0 ? 1 : -1) * (16 + (i % 6) * 8));
      return `<span class="oc-particle ${isLoss ? "fall" : "rise"}" style="left:${left}%;width:${size}px;height:${size}px;background:${col};box-shadow:0 0 10px ${col};animation-duration:${dur}s;animation-delay:${delay}s;--dx:${dx}px"></span>`;
    }).join("");
  }

  overlay.classList.remove("hidden", "active", "ready", "exiting", "is-victory", "is-defeat");
  overlay.classList.add(isLoss ? "is-defeat" : "is-victory");
  void overlay.offsetWidth;
  requestAnimationFrame(() => {
    overlay.classList.add("active");
  });

  state.outcomeCinematic.active = true;
  state.outcomeCinematic.canContinue = false;

  // Sync victory/defeat audio with shockwave & crest reveal beat
  const sfxTimer = setTimeout(() => {
    if (!state.outcomeCinematic.active) return;
    sfx.play(isLoss ? "defeat" : "victory");
  }, 420);

  // Reveal "Click to Continue" gate after animation settles (prevents accidental click while shooting)
  const readyTimer = setTimeout(() => {
    if (!state.outcomeCinematic.active) return;
    state.outcomeCinematic.canContinue = true;
    overlay.classList.add("ready");
  }, 1650);

  state.outcomeCinematic.timers.push(sfxTimer, readyTimer);
}

window.openMatchOutcomeCinematic = (payload) => {
  const room = payload?.room || state.room;
  const winId = Number(payload?.winningTeamId || 0);
  const myFactionId = Number(payload?.meta?.myFactionId || getMyCommander()?.factionId || 0);
  const won = Boolean(myFactionId && winId && myFactionId === winId);
  const isLoss = Boolean(myFactionId && winId && myFactionId !== winId);
  state.postMatch = {
    gameId: room?.match?.gameId || `local_${Date.now()}`,
    room: room ? JSON.parse(JSON.stringify(room)) : null,
    roomCode: room?.code || "",
    matchType: room?.matchType || "custom",
    battleMode: room?.battleMode || "normal",
    mapName: room?.mapName || "main",
    winningTeamId: winId,
    factionStats: payload?.factionStats || [],
    livingPlayers: room?.match?.livingPlayers || [],
    matchSummary: room?.match?.matchSummary || null,
    durationSec: Number(room?.match?.timeRunning || 0),
    myFactionId,
    myCommanderId: state.settings.commanderId,
    won,
    isLoss,
    meta: payload?.meta || {},
  };
  state.postMatchTab = "factions";
  startOutcomeCinematic(state.postMatch);
};

function continueFromOutcomeCinematic() {
  if (!state.outcomeCinematic.active || !state.outcomeCinematic.canContinue) return;
  state.outcomeCinematic.canContinue = false;
  state.outcomeCinematic.active = false;
  clearOutcomeTimers();
  sfx.play("click");

  const overlay = $("outcome-cinematic");
  if (overlay) {
    overlay.classList.remove("ready");
    overlay.classList.add("exiting");
  }

  window.CommanderMap?.close();
  navigateTo("post-match", { wipe: false });

  setTimeout(() => {
    overlay?.classList.add("hidden");
    overlay?.classList.remove("active", "exiting", "is-victory", "is-defeat");
  }, 340);
}

function buildFallbackCommanders(snapshot) {
  const out = [];
  const factions = snapshot.room?.factions || [];
  const statsByTeam = new Map((snapshot.factionStats || []).map((s) => [s.teamId, s]));
  for (const f of factions) {
    const st = statsByTeam.get(f.id) || { alive: 0, total: f.usedBots || 0, kills: 0, damageDealt: 0 };
    const cmds = f.commanders || [];
    if (cmds.length === 0) {
      out.push({
        teamId: f.id,
        commanderId: "",
        commanderName: f.name,
        hasGeneral: false,
        generalKills: 0,
        generalDamage: 0,
        generalAlive: false,
        botKills: st.kills || 0,
        botDamage: st.damageDealt || 0,
        botsAlive: st.alive || 0,
        botsTotal: st.total || 0,
        totalKills: st.kills || 0,
        totalDamage: st.damageDealt || 0,
        bestBotName: "",
        bestBotKills: 0,
        bestBotDamage: 0,
      });
    } else {
      for (const c of cmds) {
        const botsCnt = (c.bots || []).reduce((s, b) => s + (b.count || 0), 0);
        out.push({
          teamId: f.id,
          commanderId: c.id,
          commanderName: c.name,
          hasGeneral: snapshot.battleMode === "war_general",
          generalKills: 0,
          generalDamage: 0,
          generalAlive: Boolean(st.generalsAlive > 0),
          botKills: Math.round((st.kills || 0) / cmds.length),
          botDamage: Math.round((st.damageDealt || 0) / cmds.length),
          botsAlive: Math.round((st.alive || 0) / cmds.length),
          botsTotal: botsCnt || Math.round((st.total || 0) / cmds.length),
          totalKills: Math.round((st.kills || 0) / cmds.length),
          totalDamage: Math.round((st.damageDealt || 0) / cmds.length),
          bestBotName: c.bots?.[0]?.label || "",
          bestBotKills: 0,
          bestBotDamage: 0,
        });
      }
    }
  }
  return out;
}

function renderPostMatchHub() {
  const snap = state.postMatch;
  const screen = $("screen-post-match");
  if (!snap || !screen) return;

  const isWin = Boolean(snap.won);
  const isLoss = Boolean(snap.isLoss);
  screen.classList.toggle("is-defeat", isLoss);
  screen.classList.toggle("is-victory", !isLoss);

  const factions = snap.room?.factions || [];
  const winId = Number(snap.winningTeamId || 0);
  const winner = factions.find((f) => f.id === winId);
  const statsByTeam = new Map((snap.factionStats || []).map((s) => [s.teamId, s]));

  $("pm-crest-img").src = isLoss ? "assets/img/crossed-swords.svg" : "assets/img/crown.svg";
  $("pm-eyebrow").textContent = `${battleModeLabel(snap.battleMode)} · BÁO CÁO CHIẾN TRƯỜNG`;
  $("pm-title").textContent = isLoss ? "THẤT BẠI" : (isWin ? "CHIẾN THẮNG" : "KẾT THÚC");
  const wChip = $("pm-winner-chip");
  if (wChip) {
    wChip.textContent = winner ? `🏆 ${winner.name}` : "Kết thúc trận";
    wChip.style.color = winner ? winner.color : "#fae39c";
  }
  $("pm-subtitle").textContent = getEndReasonSubtitle(snap.meta?.endReason, isWin, isLoss);

  const totalKillsAll = (snap.factionStats || []).reduce((s, f) => s + (f.kills || 0), 0);
  const mapLbl = MAP_LABELS[snap.mapName] || String(snap.mapName || "MAIN").toUpperCase();
  $("pm-meta-pills").innerHTML = `
    <span class="pm-meta-pill">Chế độ <strong>${escapeHtml(battleModeLabel(snap.battleMode))}</strong></span>
    <span class="pm-meta-pill">Bản đồ <strong>${escapeHtml(mapLbl)}</strong></span>
    <span class="pm-meta-pill">Thời gian <strong>${fmtMatchDuration(snap.durationSec)}</strong></span>
    <span class="pm-meta-pill">Tổng hạ gục <strong>${totalKillsAll}</strong></span>
  `;

  const commanders = Array.isArray(snap.matchSummary?.commanders) && snap.matchSummary.commanders.length > 0
    ? snap.matchSummary.commanders
    : buildFallbackCommanders(snap);
  const topUnits = Array.isArray(snap.matchSummary?.topUnits) && snap.matchSummary.topUnits.length > 0
    ? snap.matchSummary.topUnits
    : (snap.livingPlayers || []).slice(0, 10).map((p) => ({
      id: p.id,
      name: p.name,
      botLabel: p.botLabel || (p.isWarGeneral ? "Chủ Tướng" : p.name),
      teamId: p.teamId,
      commanderId: p.commanderId || "",
      commanderName: p.commanderName || "",
      isWarGeneral: Boolean(p.isWarGeneral),
      kills: p.kills || 0,
      damageDealt: 0,
      damageTaken: 0,
      timeAlive: snap.durationSec || 0,
      dead: false,
      weapon: p.weapon || "fists",
    })).sort((a, b) => b.kills - a.kills);

  const myStat = statsByTeam.get(snap.myFactionId) || null;
  const myCmd = commanders.find((c) => c.commanderId === snap.myCommanderId) || null;
  const scoreParts = factions.map((f) => `${statsByTeam.get(f.id)?.kills ?? 0}`).join(" : ");
  const mvp = topUnits[0] || null;

  const myGenStat = snap.battleMode === "war_general" && myStat && typeof myStat.generalsTotal === "number"
    ? (myStat.generalsAlive > 0 ? "Sống sót" : "Tử trận")
    : `${myStat?.alive ?? 0}/${myStat?.total ?? 0}`;
  const kpi4Label = snap.battleMode === "war_general" ? "Chủ Tướng Phe Bạn" : "Quân Số Sống Sót";
  const kpi4Sub = snap.battleMode === "war_general"
    ? (myStat && myStat.generalsAlive > 0
      ? `Chủ tướng hạ ${myCmd?.generalKills ?? 0} địch`
      : "Tướng đã ngã xuống")
    : `Phe bạn còn ${myStat?.alive ?? 0} đơn vị`;

  $("pm-kpi-strip").innerHTML = `
    <div class="pm-kpi-card" style="--k-accent:rgba(250,227,156,0.65)">
      <span class="pm-kpi-label">Tỉ Số Hạ Gục Phe</span>
      <span class="pm-kpi-value">${escapeHtml(scoreParts || String(totalKillsAll))}</span>
      <span class="pm-kpi-sub">${factions.map((f) => escapeHtml(f.name)).join(" vs ")}</span>
    </div>
    <div class="pm-kpi-card" style="--k-accent:rgba(78,242,228,0.65)">
      <span class="pm-kpi-label">Thành Tích Của Bạn</span>
      <span class="pm-kpi-value">${myCmd ? myCmd.totalKills : (myStat?.kills ?? 0)} Kills</span>
      <span class="pm-kpi-sub">Sát thương: ${(myCmd ? myCmd.totalDamage : (myStat?.damageDealt ?? 0)).toLocaleString("vi-VN")} DMG</span>
    </div>
    <div class="pm-kpi-card" style="--k-accent:rgba(251,191,36,0.8)">
      <span class="pm-kpi-label">MVP Trận Đấu</span>
      <span class="pm-kpi-value">${mvp ? escapeHtml(mvp.isWarGeneral ? `${mvp.name}` : (mvp.botLabel || mvp.name)) : "—"}</span>
      <span class="pm-kpi-sub">${mvp ? `${mvp.kills} Kills · ${(mvp.damageDealt || 0).toLocaleString("vi-VN")} DMG` : "Chưa có dữ liệu"}</span>
    </div>
    <div class="pm-kpi-card" style="--k-accent:${isLoss ? "rgba(239,68,68,0.75)" : "rgba(52,211,153,0.75)"}">
      <span class="pm-kpi-label">${kpi4Label}</span>
      <span class="pm-kpi-value">${escapeHtml(myGenStat)}</span>
      <span class="pm-kpi-sub">${escapeHtml(kpi4Sub)}</span>
    </div>
  `;

  // Factions scoreboard tab
  const maxCmdDmg = Math.max(100, ...commanders.map((c) => c.totalDamage || 0));
  $("pm-factions-grid").innerHTML = factions.map((f) => {
    const st = statsByTeam.get(f.id) || { alive: 0, total: f.usedBots || 0, kills: 0, damageDealt: 0 };
    const fIsWin = f.id === winId;
    const fCmds = commanders.filter((c) => c.teamId === f.id);
    const dmgTotal = st.damageDealt ?? fCmds.reduce((s, c) => s + (c.totalDamage || 0), 0);
    const rowsHtml = fCmds.map((c) => {
      const isMe = c.commanderId && c.commanderId === snap.myCommanderId;
      const pct = Math.max(3, Math.min(100, Math.round(((c.totalDamage || 0) / maxCmdDmg) * 100)));
      const genLine = c.hasGeneral
        ? `<span>👑 Tướng: <strong>${c.generalKills}K</strong> (${c.generalAlive ? "Sống" : "Tử trận"})</span>`
        : "";
      const bestLine = c.bestBotName
        ? `Bot nổi bật: ${escapeHtml(c.bestBotName)} (${c.bestBotKills} Kills)`
        : "";
      return `<div class="pm-cmd-row${isMe ? " is-me" : ""}">
        <div class="pm-cmd-top">
          <span class="pm-cmd-name">${escapeHtml(c.commanderName)}${isMe ? `<span class="me-tag">BẠN</span>` : ""}</span>
          <div class="pm-cmd-stats">
            ${genLine}
            <span>Bot: <strong>${c.botsAlive}/${c.botsTotal}</strong></span>
            <span>Kills: <strong>${c.totalKills}</strong></span>
            <span>DMG: <strong>${(c.totalDamage || 0).toLocaleString("vi-VN")}</strong></span>
          </div>
        </div>
        <div class="pm-dmg-bar-track"><div class="pm-dmg-bar-fill" style="width:${pct}%"></div></div>
        <div class="pm-cmd-sub"><span>${bestLine}</span><span>Hạ gục bởi Bot: ${c.botKills}</span></div>
      </div>`;
    }).join("");
    return `<div class="pm-faction-card${fIsWin ? " winner" : ""}" style="--f-color:${escapeHtml(f.color)}">
      <div class="pm-fc-head">
        <div class="pm-fc-title">
          <span>${escapeHtml(f.name)}</span>
          <span class="pm-fc-badge${fIsWin ? "" : " lost"}">${fIsWin ? "CHIẾN THẮNG" : "THẤT BẠI"}</span>
        </div>
        <div class="pm-fc-totals">Sống ${st.alive}/${st.total} · ${st.kills} Kills · ${dmgTotal.toLocaleString("vi-VN")} DMG</div>
      </div>
      <div class="pm-cmd-list">${rowsHtml || `<div class="muted">Không có dữ liệu chỉ huy.</div>`}</div>
    </div>`;
  }).join("");

  // MVP Top Units tab
  const factionColorMap = new Map(factions.map((f) => [f.id, f.color]));
  const mvpRows = topUnits.map((u, idx) => {
    const rankCls = idx === 0 ? "r1" : idx === 1 ? "r2" : idx === 2 ? "r3" : "";
    const rankTxt = idx === 0 ? "#1 MVP" : `#${idx + 1}`;
    const fColor = factionColorMap.get(u.teamId) || FACTION_COLORS[(u.teamId - 1) % FACTION_COLORS.length] || "#4ef2e4";
    return `<div class="pm-mvp-row" style="--f-color:${escapeHtml(fColor)}">
      <span class="pm-rank-pill ${rankCls}">${rankTxt}</span>
      <div class="pm-unit-name">
        <span>${escapeHtml(u.isWarGeneral ? u.name : (u.botLabel || u.name))}</span>
        ${u.isWarGeneral ? `<span class="pm-unit-tag">👑 CHỦ TƯỚNG</span>` : ""}
      </div>
      <span class="muted">${escapeHtml(u.commanderName || "—")}</span>
      <strong>${u.kills} Kills</strong>
      <span>${(u.damageDealt || 0).toLocaleString("vi-VN")} DMG</span>
      <span>${fmtMatchDuration(u.timeAlive)}</span>
      <span class="pm-status-pill${u.dead ? " dead" : ""}">${u.dead ? "Đã ngã" : "Sống"}</span>
    </div>`;
  }).join("");
  $("pm-mvp-list").innerHTML = `
    <div class="pm-mvp-row head">
      <span>Hạng</span>
      <span>Chiến Binh</span>
      <span>Chỉ Huy</span>
      <span>Hạ Gục</span>
      <span>Sát Thương</span>
      <span>Sinh Tồn</span>
      <span>Trạng Thái</span>
    </div>
    ${mvpRows || `<div class="muted" style="padding:16px;">Chưa có dữ liệu đơn vị nổi bật.</div>`}
  `;

  // Sync active tab
  document.querySelectorAll(".pm-tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.pmTab === state.postMatchTab);
  });
  $("pm-panel-factions")?.classList.toggle("hidden", state.postMatchTab !== "factions");
  $("pm-panel-mvp")?.classList.toggle("hidden", state.postMatchTab !== "mvp");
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
    return { id: bot.id, label: botDisplayName(bot), count: x.count, botRole: bot.botRole || "rl", commanderReady: Boolean(bot.commanderReady) };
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

  // Keybinds Settings Tab (Survev-faithful + BotBattle War General overrides)
  const KB_DEFAULTS = {
    MoveUp: { type: 1, code: 87 }, MoveDown: { type: 1, code: 83 }, MoveLeft: { type: 1, code: 65 }, MoveRight: { type: 1, code: 68 },
    Fire: { type: 2, code: 0 }, Reload: { type: 1, code: 82 }, Interact: { type: 1, code: 70 }, Cancel: { type: 1, code: 88 },
    EquipPrimary: { type: 1, code: 49 }, EquipSecondary: { type: 1, code: 50 }, EquipMelee: { type: 1, code: 51 }, EquipThrowable: { type: 1, code: 52 },
    EquipLastWeap: { type: 1, code: 81 }, StowWeapons: { type: 1, code: 69 }, SwapWeapSlots: { type: 1, code: 84 },
    EquipNextWeap: { type: 3, code: 1 }, EquipPrevWeap: { type: 3, code: -1 },
    UseBandage: { type: 1, code: 55 }, UseHealthKit: { type: 1, code: 56 }, UseSoda: { type: 1, code: 57 }, UsePainkiller: { type: 1, code: 48 },
    CommandMenu: { type: 2, code: 2 }, TacticalMap: { type: 1, code: 71 }, CancelOrders: { type: 1, code: 90 }, EmoteMenu: { type: 1, code: 67 },
  };
  const KB_GROUPS = [
    { title: "Chỉ huy & Bản đồ (BotBattle)", items: [["CommandMenu", "Menu Điều Phối Quân (5 Lệnh)"], ["TacticalMap", "Bản Đồ Chiến Thuật RTS"], ["CancelOrders", "Dừng Lệnh Chỉ Thị (Tất cả Bot)"], ["EmoteMenu", "Biểu Cảm (Emote)"]] },
    { title: "Di chuyển", items: [["MoveUp", "Đi Lên"], ["MoveDown", "Đi Xuống"], ["MoveLeft", "Đi Trái"], ["MoveRight", "Đi Phải"]] },
    { title: "Chiến đấu", items: [["Fire", "Bắn"], ["Reload", "Nạp Đạn"], ["Interact", "Tương Tác / Nhặt / Cứu"], ["Cancel", "Hủy Dùng Đồ"]] },
    { title: "Vũ khí", items: [["EquipPrimary", "Vũ khí 1"], ["EquipSecondary", "Vũ khí 2"], ["EquipMelee", "Cận chiến"], ["EquipThrowable", "Lựu đạn"], ["EquipLastWeap", "Súng trước đó"], ["SwapWeapSlots", "Đảo ô súng"], ["StowWeapons", "Cất vũ khí"], ["EquipNextWeap", "Súng kế tiếp"], ["EquipPrevWeap", "Súng lùi lại"]] },
    { title: "Dược phẩm", items: [["UseBandage", "Băng gạc"], ["UseHealthKit", "Túi cứu thương"], ["UseSoda", "Nước ngọt"], ["UsePainkiller", "Thuốc giảm đau"]] },
  ];
  const formatKbVal = (val) => {
    if (!val || !val.type) return "Chưa gán";
    if (val.type === 2) return val.code === 0 ? "Chuột Trái" : val.code === 2 ? "Chuột Phải" : val.code === 1 ? "Chuột Giữa" : `Chuột ${val.code}`;
    if (val.type === 3) return val.code > 0 ? "Cuộn Xuống" : "Cuộn Lên";
    const c = Number(val.code);
    if (c >= 65 && c <= 90) return String.fromCharCode(c);
    if (c >= 48 && c <= 57) return String.fromCharCode(c);
    const special = { 32: "Space", 16: "Shift", 17: "Ctrl", 18: "Alt", 9: "Tab", 13: "Enter", 27: "Esc" };
    return special[c] || `Key ${c}`;
  };
  let draftKeybinds = { ...KB_DEFAULTS, ...(state.settings.keybinds || {}) };
  let listeningKbKey = null;
  const finishKbCapture = (newVal) => {
    if (!listeningKbKey) return;
    if (newVal) {
      for (const k of Object.keys(draftKeybinds)) {
        const cur = draftKeybinds[k];
        if (k !== listeningKbKey && cur && cur.type === newVal.type && Number(cur.code) === Number(newVal.code)) {
          draftKeybinds[k] = null;
        }
      }
      draftKeybinds[listeningKbKey] = newVal;
    }
    listeningKbKey = null;
    $("kb-capture-hint")?.classList.add("hidden");
    renderKeybindsSettings();
  };
  const renderKeybindsSettings = () => {
    const list = $("keybinds-list");
    if (!list) return;
    list.innerHTML = KB_GROUPS.map((g) => `
      <div class="kb-group-title">${g.title}</div>
      ${g.items.map(([k, lbl]) => `
        <div class="kb-row">
          <span>${lbl}</span>
          <button type="button" class="kb-bind-btn${listeningKbKey === k ? " listening" : ""}" data-kb="${k}">${listeningKbKey === k ? "Đang chờ..." : formatKbVal(draftKeybinds[k])}</button>
        </div>
      `).join("")}
    `).join("");
    list.querySelectorAll(".kb-bind-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        listeningKbKey = btn.dataset.kb;
        $("kb-capture-hint")?.classList.remove("hidden");
        renderKeybindsSettings();
      });
    });
  };
  window.addEventListener("keydown", (e) => {
    if (!listeningKbKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") { listeningKbKey = null; $("kb-capture-hint")?.classList.add("hidden"); renderKeybindsSettings(); return; }
    finishKbCapture({ type: 1, code: e.keyCode });
  }, true);
  window.addEventListener("mousedown", (e) => {
    if (!listeningKbKey) return;
    if (e.target?.closest?.(".kb-bind-btn")) return;
    e.preventDefault();
    e.stopPropagation();
    finishKbCapture({ type: 2, code: e.button });
  }, true);
  window.addEventListener("wheel", (e) => {
    if (!listeningKbKey) return;
    e.preventDefault();
    finishKbCapture({ type: 3, code: e.deltaY > 0 ? 1 : -1 });
  }, { passive: false, capture: true });
  document.querySelector('[data-stab="keybinds"]')?.addEventListener("click", () => {
    draftKeybinds = { ...KB_DEFAULTS, ...(state.settings.keybinds || {}) };
    renderKeybindsSettings();
  });
  $("btn-reset-keybinds")?.addEventListener("click", () => {
    draftKeybinds = { ...KB_DEFAULTS };
    listeningKbKey = null;
    $("kb-capture-hint")?.classList.add("hidden");
    renderKeybindsSettings();
    toast("Đã khôi phục phím tắt mặc định!", "");
  });
  $("btn-save-keybinds")?.addEventListener("click", async () => {
    state.settings = await api.saveSettings({ keybinds: draftKeybinds });
    window.CommanderMap?.applyKeybinds(state.settings.keybinds);
    toast("Đã lưu & đồng bộ Phím tắt!", "ok");
  });

  // Home navigation
  $("home-profile-btn").addEventListener("click", () => openProfileFrom("home"));
  $("btn-home-custom").addEventListener("click", () => navigateTo("casual-modes"));
  $("btn-home-ranked").addEventListener("click", () => openMatchmakingMode("ranked_war_general"));

  // Casual modes selector
  $("btn-modes-back").addEventListener("click", () => navigateTo("home"));
  $("btn-modes-bot-settings").addEventListener("click", () => openBotStudioFrom("casual-modes"));
  $("btn-modes-audio").addEventListener("click", () => { sfx.toggleMute(); syncAudioUI(); });
  $("btn-modes-settings").addEventListener("click", () => openSettingsTab("server"));
  $("btn-mode-war-general")?.addEventListener("click", () => openMatchmakingMode("casual_war_general"));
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
    const dest = (state.queueMode === "ranked_war_general" || state.queueMode === "ranked_commander") ? "home" : "casual-modes";
    leaveCurrentParty();
    navigateTo(dest);
  });
  $("btn-ranked-leave-party").addEventListener("click", () => {
    leaveCurrentParty();
    ensurePartyConnection();
    toast("Đã rời tổ đội cũ và tạo tổ đội mới.", "");
  });
  $("btn-ranked-bot-settings").addEventListener("click", () => openBotStudioFrom("ranked"));
  $("ranked-armory-pill")?.addEventListener("click", () => openArmoryFrom("ranked"));
  $("room-armory-pill")?.addEventListener("click", () => openArmoryFrom("room"));
  $("btn-ranked-find").addEventListener("click", () => {
    if (!state.serverOnline) return openSettingsTab("server");
    if (!state.bots.length) {
      toast("Hãy nạp ít nhất 1 bot vào Kho Bot trước khi tìm trận!", "err");
      return openArmoryFrom("ranked");
    }
    const members = state.party?.members || [];
    const me = members.find((m) => m.id === state.settings.commanderId);
    if (me?.isLeader) sendWs({ type: "queue_start", queueMode: state.queueMode });
    else if (me) sendWs({ type: "party_set_ready", ready: !me.ready });
    else ensurePartyConnection();
  });

  // Match Found Ready Check (10s)
  $("btn-mac-accept")?.addEventListener("click", () => {
    if (!state.matchCheck) return;
    sfx.play("ready");
    sendWs({ type: "match_check_respond", checkId: state.matchCheck.checkId, accept: true });
  });
  $("btn-mac-decline")?.addEventListener("click", () => {
    if (!state.matchCheck) return;
    sendWs({ type: "match_check_respond", checkId: state.matchCheck.checkId, accept: false });
    closeMatchCheck();
  });

  // Draft / Champion Select events (45s)
  $("btn-draft-audio")?.addEventListener("click", () => { sfx.toggleMute(); syncAudioUI(); });
  $("btn-draft-settings")?.addEventListener("click", () => openSettingsTab("server"));
  $("btn-draft-leave")?.addEventListener("click", () => {
    stopDraftTimer();
    closeVsReveal();
    const wasMatchmade = state.draft?.matchType === "ranked" || state.draft?.matchType === "casual";
    sendWs({ type: "leave_room" });
    state.draft = null;
    state.draftRoomCode = "";
    state.room = null;
    navigateTo(wasMatchmade ? "ranked" : "home");
  });
  $("btn-draft-even")?.addEventListener("click", () => {
    const { me, maxAllowed } = getMyDraftInfo();
    if (!state.draft || !me || me.draftLocked || !state.bots.length) return;
    const base = Math.floor(maxAllowed / state.bots.length);
    let rem = maxAllowed - base * state.bots.length;
    for (const b of state.bots) {
      state.draftCounts[b.id] = base + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
    }
    sfx.play("pick");
    scheduleDraftSync();
    renderDraftCenter();
  });
  $("btn-draft-clear")?.addEventListener("click", () => {
    const { me } = getMyDraftInfo();
    if (!state.draft || !me || me.draftLocked) return;
    for (const b of state.bots) state.draftCounts[b.id] = 0;
    sfx.play("click");
    scheduleDraftSync();
    renderDraftCenter();
  });
  $("btn-draft-lock")?.addEventListener("click", lockInDraft);
  $("draft-chat-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = $("draft-chat-input");
    const val = inp?.value.trim();
    if (!val) return;
    sendWs({ type: "draft_chat", text: val });
    inp.value = "";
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
    const m = btn.dataset.bmode;
    state.createBattleMode = (m === "war_general" || m === "commander") ? m : "normal";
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
    if (!state.bots.length) {
      toast("Hãy nạp ít nhất 1 bot vào Kho Bot trước!", "err");
      return openArmoryFrom("room");
    }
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

  // Commander / Unified Battlefield Viewer actions + Surrender Vote & Waiting-Room Return
  $("btn-cmd-spectate").addEventListener("click", () => {
    window.CommanderMap?.toggleTacticalMap();
  });
  const returnToWaitingRoomFromMatch = async () => {
    $("cmd-resign-modal")?.classList.add("hidden");
    $("cmd-victory-modal")?.classList.add("hidden");
    closeSurrenderVote();
    const matchAlreadyOver = !state.room || state.room.status === "finished" || Boolean(state.room.match?.over);
    if (matchAlreadyOver) {
      await api.stopAllBots();
    }
    const wasMatchmade = state.room?.matchType === "ranked" || state.room?.matchType === "casual";
    const roomCode = state.room?.code || "";
    window.CommanderMap?.close();
    sendWs({ type: "return_to_waiting_room", roomCode });
    if (wasMatchmade) {
      state.room = null;
      navigateTo("ranked");
      renderRankedScreen();
    } else if (state.room) {
      navigateTo("room");
      renderRoom();
    } else {
      navigateTo("home");
    }
  };
  const getActiveFactionMateCount = () => {
    const me = getMyCommander();
    if (!state.room || !me) return 1;
    const f = state.room.factions.find((x) => x.id === me.factionId);
    if (!f) return 1;
    return Math.max(1, f.commanders.filter((c) => c.inMatch !== false).length);
  };
  const requestExitMatch = () => {
    const stillPlaying = state.room?.status === "in_match" || state.room?.status === "starting";
    if (!stillPlaying) {
      void returnToWaitingRoomFromMatch();
      return;
    }
    const n = getActiveFactionMateCount();
    const titleEl = $("cmd-resign-title");
    const descEl = $("cmd-resign-desc");
    const confirmEl = $("btn-cmd-resign-confirm");
    const lobbyEl = $("btn-cmd-resign-lobby");
    if (n <= 1) {
      if (titleEl) titleEl.textContent = "XÁC NHẬN ĐẦU HÀNG";
      if (descEl) descEl.textContent = "Toàn bộ bot phe bạn sẽ rút khỏi trận đấu ngay lập tức và bạn sẽ quay về phòng chờ.";
      if (confirmEl) confirmEl.textContent = "Đầu Hàng & Về Phòng Chờ";
      lobbyEl?.classList.add("hidden");
    } else {
      const req = n <= 2 ? n : n - 1;
      if (titleEl) titleEl.textContent = "BỎ PHIẾU ĐẦU HÀNG";
      if (descEl) descEl.textContent = `Cần ${req}/${n} đồng đội đồng ý để phe bạn đầu hàng (cách 120s giữa các lần mở bỏ phiếu).`;
      if (confirmEl) confirmEl.textContent = "Mở Bỏ Phiếu Đầu Hàng";
      lobbyEl?.classList.remove("hidden");
    }
    $("cmd-resign-modal")?.classList.remove("hidden");
  };
  $("btn-cmd-leave").addEventListener("click", requestExitMatch);
  $("btn-match-resign")?.addEventListener("click", requestExitMatch);
  $("btn-cmd-resign-cancel")?.addEventListener("click", () => $("cmd-resign-modal")?.classList.add("hidden"));
  $("btn-cmd-resign-close")?.addEventListener("click", () => $("cmd-resign-modal")?.classList.add("hidden"));
  $("btn-cmd-resign-lobby")?.addEventListener("click", () => void returnToWaitingRoomFromMatch());
  $("btn-cmd-resign-confirm")?.addEventListener("click", () => {
    $("cmd-resign-modal")?.classList.add("hidden");
    sendWs({ type: "resign_match" });
  });
  $("btn-cmd-victory-exit").addEventListener("click", () => void returnToWaitingRoomFromMatch());
  $("btn-sv-yes")?.addEventListener("click", () => sendWs({ type: "surrender_vote", agree: true }));
  $("btn-sv-no")?.addEventListener("click", () => sendWs({ type: "surrender_vote", agree: false }));

  // Cinematic Click-to-Continue Gate & Dedicated Post-Match Stats Hub
  $("outcome-cinematic")?.addEventListener("click", () => continueFromOutcomeCinematic());
  window.addEventListener("keydown", (e) => {
    if (state.outcomeCinematic.active && state.outcomeCinematic.canContinue && (e.key === " " || e.key === "Enter")) {
      e.preventDefault();
      continueFromOutcomeCinematic();
    }
  });
  document.querySelectorAll(".pm-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.postMatchTab = btn.dataset.pmTab || "factions";
      sfx.play("click");
      document.querySelectorAll(".pm-tab").forEach((b) => b.classList.toggle("active", b === btn));
      $("pm-panel-factions")?.classList.toggle("hidden", state.postMatchTab !== "factions");
      $("pm-panel-mvp")?.classList.toggle("hidden", state.postMatchTab !== "mvp");
    });
  });
  $("btn-pm-return-lobby")?.addEventListener("click", async () => {
    const snap = state.postMatch;
    const roomCode = snap?.roomCode || state.room?.code || "";
    const wasMatchmade = (snap?.matchType || state.room?.matchType) === "ranked" || (snap?.matchType || state.room?.matchType) === "casual";
    await api.stopAllBots();
    window.CommanderMap?.close();
    sendWs({ type: "return_to_waiting_room", roomCode });
    state.postMatch = null;
    if (wasMatchmade) {
      state.room = null;
      navigateTo("ranked");
      renderRankedScreen();
    } else if (state.room) {
      navigateTo("room");
      renderRoom();
    } else {
      navigateTo("home");
    }
  });
  $("btn-pm-leave-party")?.addEventListener("click", async () => {
    const snap = state.postMatch;
    await api.stopAllBots();
    window.CommanderMap?.close();
    if (state.party) {
      leaveCurrentParty();
    }
    if (state.room || snap?.roomCode) {
      sendWs({ type: "leave_room" });
      state.room = null;
    }
    state.postMatch = null;
    navigateTo("home");
  });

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
      commanderReady: Boolean(b.commanderReady),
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
    onIssueOrder: async ({ unitIds, order, unitOrders, cancelAll = false }) => {
      sfx.play("click");
      // 1. Instant local delivery (<1ms stdin NDJSON to running bots)
      if (cancelAll) {
        await api.sendCommanderOrder({ unitIds: "all", order: order || { orderId: Date.now(), stance: "free" } });
      } else {
        await api.sendCommanderOrder({ unitIds, order, unitOrders });
      }
      // 2. Server sync so teammates see arrows & Server Auto-Steer drives/releases v1 bots immediately
      sendWs({
        type: "commander_order",
        botUnitIds: Array.isArray(unitIds) ? unitIds : [],
        cancelAll: Boolean(cancelAll),
        order,
        unitOrders,
      });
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
