/* AI 비서실 — 카카오톡 스타일 3자 회의 클라이언트 */
(() => {
  "use strict";

  const cfg = window.AI_OFFICE_CONFIG || {};
  const BASE = String(cfg.RELAY_BASE_URL || "").trim().replace(/\/+$/, "");

  const PEOPLE = {
    me: { name: "나", side: "right" },
    muse: { name: "뮤즈", side: "left", avatar: "avatar-muse.jpg" },
    dot: { name: "닷츠", side: "left", avatar: "avatar-dot.jpg" },
    pickle: { name: "피클", side: "left", avatar: "avatar-pickle.jpg" },
  };
  const SHORT = { muse: "뮤즈", dot: "닷츠", pickle: "피클", me: "나" };
  const SOURCE_PERSON = { web: "muse", "agent-room": "muse", dot: "dot", pickle: "pickle" };

  const ROOM_META = {
    group: { title: "AI 비서실 단톡방", count: "3", defaultSub: "뮤즈 · 닷츠 · 피클 3인 자동 회의", type: "group" },
    duo: { title: "뮤즈 · 닷츠 톡", count: "2", defaultSub: "뮤즈 · 닷츠 2인 자동 회의", type: "group" },
    dot: { title: "닷츠 (ChatGPT Dot)", count: "", defaultSub: "실행 · 수치 · 데이터 검증", type: "dm", avatar: "avatar-dot.jpg" },
    pickle: { title: "피클 (타로)", count: "", defaultSub: "일정 · 체크리스트 · 총괄 비서", type: "dm", avatar: "avatar-pickle.jpg" },
    muse: { title: "뮤즈 (메타 뮤즈)", count: "", defaultSub: "기획 · 콘텐츠 · 아이디어", type: "dm", avatar: "avatar-muse.jpg" },
  };
  // 서버 회의방 이름 → 화면 방 id
  const SERVER_ROOM = { group3: "group", "duo-muse-dot": "duo" };
  // 회의방(자동 회의)인 방과 그 참가자 구성
  const MEETING_ROOMS = ["group", "duo"];
  const ROOM_PARTICIPANTS = {
    group: ["agent-room", "dot", "pickle"],
    duo: ["agent-room", "dot"],
  };
  const ROOM_START_CHOICES = {
    group: ["agent-room", "dot", "pickle"],
    duo: ["agent-room", "dot"],
  };

  const SK = {
    session: "ai_office_session",
    nav: "ai_office_nav",
    turns: "ai_office_turns",
    turnsV: "ai_office_turns_version",
    startWith: "ai_office_start_with",
    autoReply: "ai_office_auto_reply",
    filter: "ai_office_chat_filter",
  };

  // 3턴(빠른 결론) · 6턴(개선안) · 9턴(완성안) · 30턴(심층 분석) 중 기본은 6턴이다.
  const DEFAULT_TURNS = 6;
  // 무한모드(∞): 서버 안전 상한(30턴)까지만 돌고 자동 종료된다.
  const INFINITE_TURNS = 30;
  const TURN_CHOICES = [3, 6, 9, INFINITE_TURNS];
  // 턴 버튼에 보일 용도와 예상 소요 시간(분). 서버 통계(/api/muse-chat/stats)가 오면 그 값으로 바뀐다.
  const TURN_MODE = {
    3: { use: "빠른 결론", minutes: 5 },
    6: { use: "개선안", minutes: 9 },
    9: { use: "완성안", minutes: 14 },
    [INFINITE_TURNS]: { use: "심층 분석", minutes: 45 },
  };
  // 회의 첫 발언자(서버 SendRequest.start_with와 같은 값). 기본은 메타 뮤즈.
  const DEFAULT_START_WITH = "agent-room";
  const START_CHOICES = ["agent-room", "dot", "pickle"];
  // 서버와 같은 상한(릴레이 SendRequest.message max_length)
  const MAX_MESSAGE_CHARS = 12000;
  // 첨부 텍스트 파일 본문으로 넣을 수 있는 합계 글자 수
  const FILE_CONTENT_BUDGET = 8000;
  const MAX_TEXT_FILE_BYTES = 512 * 1024;
  // 내용을 읽어 회의 본문에 싣는 텍스트 기반 확장자
  const TEXT_EXTENSIONS = new Set([
    "txt", "md", "markdown", "csv", "tsv", "json", "log", "yml", "yaml",
    "xml", "html", "htm", "srt", "vtt", "ini", "conf", "py", "js", "css",
  ]);

  const state = {
    token: null,
    email: null,
    nav: "friends",       // friends | chats
    filter: "all",        // all | group | dm
    activeRoom: null,     // null | group | duo | dot | pickle | muse
    turns: DEFAULT_TURNS,
    turnEta: {},         // 턴 수 → 예상 소요 시간(분). 서버 통계로 채운다.
    startWith: DEFAULT_START_WITH,
    autoReply: false,
    feed: [],
    feedLoaded: false,   // 서버 피드를 한 번이라도 받았는지
    roomRestorePending: false, // 방에 들어온 첫 렌더에서 마지막 읽은 위치를 복원할 차례인지
    renderingFeed: false,      // renderRoom이 피드를 다시 그리는 중(스크롤 저장 잠시 멈춤)
    timer: null,
    sending: false,
    acking: false,
    pendingMeetingId: null,
    stopping: false,
    confirming: false,
  };

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  // 방 상단 배너는 renderRoom이 피드 맨 앞으로 옮겨 놓으므로 미리 잡아 둔다.
  const roomBannerEl = $("room-banner");

  /* ------------------------------------------------------------ 세션/요청 */
  function readSession() {
    try {
      const raw = localStorage.getItem(SK.session);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data.token || !data.expires_at) return null;
      if (data.expires_at * 1000 - 60000 < Date.now()) {
        localStorage.removeItem(SK.session);
        return null;
      }
      return data;
    } catch (err) {
      return null;
    }
  }

  function saveSession(token, email, expiresAt) {
    localStorage.setItem(SK.session, JSON.stringify({ token, email, expires_at: expiresAt }));
    state.token = token;
    state.email = email;
  }

  function clearSession() {
    localStorage.removeItem(SK.session);
    state.token = null;
    state.email = null;
    state.feed = [];
    state.feedLoaded = false;
    state.roomRestorePending = false;
  }

  async function api(path, options = {}) {
    if (!BASE) throw new Error("config.js의 RELAY_BASE_URL이 비어 있습니다.");
    const method = options.method || "GET";
    const headers = { Accept: "application/json" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (options.auth !== false && state.token) headers.Authorization = `Bearer ${state.token}`;
    let res;
    try {
      res = await fetch(BASE + path, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        cache: "no-store",
      });
    } catch (err) {
      throw new Error("릴레이 서버에 연결하지 못했습니다.");
    }
    let data = {};
    try { data = await res.json(); } catch (err) { data = {}; }
    if (res.status === 401) {
      if (options.auth !== false && state.token) {
        clearSession();
        showLogin("세션이 만료되었습니다. 다시 로그인해 주세요.");
      }
      throw new Error(typeof data.detail === "string" ? data.detail : "로그인이 필요합니다.");
    }
    if (!res.ok) {
      const detail = data.detail;
      const msg = typeof detail === "string" ? detail : (detail && detail.message) || `요청 실패 (${res.status})`;
      throw new Error(msg);
    }
    return data;
  }

  /* ------------------------------------------------------------- Google GIS */
  let gisReady = false;
  function loadGis() {
    if (window.google && window.google.accounts && window.google.accounts.id) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.defer = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error("Google 로그인 스크립트를 불러오지 못했습니다."));
      document.head.appendChild(s);
    });
  }

  function setLoginNote(text) {
    if ($("login-note")) $("login-note").textContent = text || "";
  }

  function showLogin(message) {
    stopPolling();
    $("main-screen").hidden = true;
    $("room-screen").hidden = true;
    $("login-screen").hidden = false;
    setLoginNote(message || "");
    initLogin();
  }

  function showMain() {
    $("login-screen").hidden = true;
    if ($("me-email")) $("me-email").textContent = state.email || "로그인됨";
    // 새로고침·재접속 뒤에는 history.state에 남아 있는 방으로 바로 돌아간다.
    restoreRoomFromHistory();
    if (state.activeRoom) {
      $("main-screen").hidden = true;
      $("room-screen").hidden = false;
    } else {
      $("room-screen").hidden = true;
      $("main-screen").hidden = false;
    }
    applyPrefs();
    startPolling();
    loadTurnStats();
  }

  function restoreRoomFromHistory() {
    if (state.activeRoom) return;
    let roomId = null;
    try {
      roomId = history.state && history.state.room;
    } catch (err) { roomId = null; }
    if (roomId && Object.prototype.hasOwnProperty.call(ROOM_META, roomId)) openRoom(roomId, true);
  }

  async function initLogin() {
    if (!cfg.GOOGLE_CLIENT_ID) {
      setLoginNote("config.js에 GOOGLE_CLIENT_ID가 없습니다.");
      $("dev-login-wrap").hidden = !cfg.DEV_LOGIN_EMAIL;
      return;
    }
    try { await loadGis(); } catch (err) { setLoginNote(err.message); return; }
    if (!gisReady) {
      window.google.accounts.id.initialize({
        client_id: cfg.GOOGLE_CLIENT_ID,
        callback: onGoogleCredential,
        auto_select: true,
        ux_mode: "popup",
      });
      gisReady = true;
    }
    const slot = $("google-button");
    slot.innerHTML = "";
    window.google.accounts.id.renderButton(slot, {
      theme: "outline",
      size: "large",
      shape: "pill",
      text: "signin_with",
      locale: "ko",
    });
  }

  async function onGoogleCredential(response) {
    if (!response || !response.credential) {
      setLoginNote("Google 로그인 응답을 받지 못했습니다.");
      return;
    }
    try {
      const data = await api("/api/auth/google", {
        method: "POST",
        auth: false,
        body: { id_token: response.credential },
      });
      saveSession(data.token, data.email, data.expires_at);
      showMain();
    } catch (err) {
      setLoginNote(err.message);
    }
  }

  async function devLogin() {
    if (!cfg.DEV_LOGIN_EMAIL) return;
    try {
      const data = await api("/api/auth/google", {
        method: "POST",
        auth: false,
        body: { id_token: `dev:${cfg.DEV_LOGIN_EMAIL}` },
      });
      saveSession(data.token, data.email, data.expires_at);
      showMain();
    } catch (err) {
      setLoginNote(err.message);
    }
  }

  function logout() {
    if (!confirm("로그아웃 할까요?")) return;
    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.disableAutoSelect();
    }
    flushRoomPos();
    state.activeRoom = null;
    clearSession();
    showLogin("");
  }

  /* ---------------------------------------------------------------- 설정/탭 */
  function loadPrefs() {
    const nav = localStorage.getItem(SK.nav);
    if (nav === "friends" || nav === "chats") state.nav = nav;
    const filter = localStorage.getItem(SK.filter);
    if (["all", "group", "dm"].includes(filter)) state.filter = filter;
    const turns = Number(localStorage.getItem(SK.turns) || DEFAULT_TURNS);
    if (TURN_CHOICES.includes(turns)) state.turns = turns;
    // 예전 버전에서 저장된 턴 값(3 등)은 한 번만 새 기본값(6)으로 맞춘다.
    if (!localStorage.getItem(SK.turnsV)) {
      state.turns = DEFAULT_TURNS;
      localStorage.setItem(SK.turnsV, "1");
      localStorage.setItem(SK.turns, String(state.turns));
    }
    state.autoReply = localStorage.getItem(SK.autoReply) === "1";
    const startWith = localStorage.getItem(SK.startWith);
    if (START_CHOICES.includes(startWith)) state.startWith = startWith;
  }

  function savePrefs() {
    localStorage.setItem(SK.nav, state.nav);
    localStorage.setItem(SK.filter, state.filter);
    localStorage.setItem(SK.turns, String(state.turns));
    localStorage.setItem(SK.startWith, state.startWith);
    localStorage.setItem(SK.autoReply, state.autoReply ? "1" : "0");
  }

  function applyPrefs() {
    $("view-friends").hidden = state.nav !== "friends";
    $("view-chats").hidden = state.nav !== "chats";
    document.querySelectorAll(".nav-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.nav === state.nav);
    });
    document.querySelectorAll(".f-chip").forEach((b) => {
      b.classList.toggle("active", b.dataset.filter === state.filter);
    });
    document.querySelectorAll(".turn-pill").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.turns) === state.turns);
    });
    if ($("room-start-with")) {
      const select = $("room-start-with");
      const choices = state.activeRoom ? roomStartChoices(state.activeRoom) : START_CHOICES;
      if (choices.includes(state.startWith)) select.value = state.startWith;
    }
    const autoText = state.autoReply ? "⚡ 빠른대답" : "⚡ 수동";
    [$("btn-fast-friends"), $("btn-fast-chats")].forEach((b) => {
      if (!b) return;
      b.textContent = autoText;
      b.classList.toggle("active", state.autoReply);
    });
    if ($("toggle-auto")) {
      $("toggle-auto").classList.toggle("active", state.autoReply);
    }
    applyTurnEtas();
  }

  /* ---------------------------------------------------- 턴 모드·예상 소요 시간 */
  function formatMinutes(total) {
    const minutes = Math.max(1, Math.round(Number(total) || 0));
    // 숫자와 단위 사이에서 줄이 끊기지 않게 붙임표 없는 공백(NBSP)을 쓴다.
    const nb = "\u00A0";
    if (minutes < 60) return `약${nb}${minutes}분`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `약${nb}${hours}시간${nb}${rest}분` : `약${nb}${hours}시간`;
  }

  function turnMinutes(turns) {
    const known = Number(state.turnEta[turns]);
    if (known > 0) return known;
    const meta = TURN_MODE[turns];
    return meta ? meta.minutes : 5;
  }

  // 4개 턴 버튼의 '약 ○분'을 최신 값으로 맞춘다(버튼 크기는 CSS가 네 개를 똑같이 잡는다).
  function applyTurnEtas() {
    document.querySelectorAll(".turn-pill").forEach((b) => {
      const turns = Number(b.dataset.turns);
      const eta = b.querySelector(".turn-eta");
      if (eta) eta.textContent = formatMinutes(turnMinutes(turns));
    });
  }

  // 최근 완료 회의로 계산한 모드별 평균 소요 시간을 받아 온다.
  // 기록이 없거나 서버가 예전 버전이면 기본 추정치를 그대로 둔다.
  async function loadTurnStats() {
    if (!state.token) return;
    try {
      const data = await api("/api/muse-chat/stats");
      const map = {};
      for (const row of (data && data.modes) || []) {
        const turns = Number(row && row.turns);
        const minutes = Number(row && row.estimated_minutes);
        if (turns > 0 && minutes > 0) map[turns] = minutes;
      }
      state.turnEta = map;
      applyTurnEtas();
    } catch (err) {
      /* 통계를 못 받아도 기본 추정치로 동작한다 */
    }
  }

  function switchNav(nav) {
    state.nav = nav;
    savePrefs();
    applyPrefs();
    render();
  }

  const SEEN_KEY = "ai_office_seen_replies_v1";

  function loadSeenMap() {
    try {
      const raw = localStorage.getItem(SEEN_KEY);
      if (!raw) return null;
      return JSON.parse(raw) || {};
    } catch {
      return {};
    }
  }

  function saveSeenMap(map) {
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify(map));
    } catch {}
  }

  function ensureSeenInitialized() {
    let map = loadSeenMap();
    if (map === null) {
      map = {};
      for (const it of state.feed || []) {
        if (it.reply && it.id) map[it.id] = 1;
      }
      saveSeenMap(map);
    }
    return map;
  }

  function markRoomRead(roomId) {
    if (!roomId) return;
    const map = ensureSeenInitialized();
    const threads = groupThreads(state.feed || []);
    let changed = false;
    for (const th of threads) {
      if (roomOfThread(th) !== roomId) continue;
      for (const it of th) {
        if (it.reply && it.id && !map[it.id]) {
          map[it.id] = 1;
          changed = true;
        }
      }
    }
    if (changed) saveSeenMap(map);
  }

  function openRoom(roomId, fromHistory = false) {
    if (state.activeRoom && state.activeRoom !== roomId) flushRoomPos();
    state.activeRoom = roomId;
    // 방에 들어오면 저장해 둔 마지막 읽은 위치를 복원한다(기록이 없을 때만 맨 아래).
    state.roomRestorePending = true;
    markRoomRead(roomId);
    if (!fromHistory && (!history.state || history.state.room !== roomId)) {
      try {
        history.pushState({ room: roomId }, "");
      } catch {}
    }
    const meta = ROOM_META[roomId] || ROOM_META.group;
    const isMeetingRoom = MEETING_ROOMS.includes(roomId);
    $("room-title").textContent = meta.title;
    $("room-count").textContent = meta.count || "";
    $("room-count").hidden = !meta.count;
    $("room-turns-wrap").hidden = !isMeetingRoom;
    if ($("room-start-wrap")) $("room-start-wrap").hidden = !isMeetingRoom;
    if (isMeetingRoom) renderStartChoices(roomId);
    $("room-banner").hidden = !isMeetingRoom;
    $("main-screen").hidden = true;
    $("room-screen").hidden = false;
    try { window.scrollTo(0, 0); } catch (err) {}
    renderRoom();
  }

  function roomStartChoices(roomId) {
    return ROOM_START_CHOICES[roomId] || START_CHOICES;
  }

  // 저장된 시작 순서가 이 방의 참가자에 없으면(2인방에 '피클') 첫 참가자로 맞춘다.
  function roomStartWith(roomId) {
    const choices = roomStartChoices(roomId);
    return choices.includes(state.startWith) ? state.startWith : choices[0];
  }

  // 방마다 시작 선택지를 다시 그린다(2인방에는 피클이 없다).
  function renderStartChoices(roomId) {
    const select = $("room-start-with");
    if (!select) return;
    const choices = roomStartChoices(roomId);
    select.innerHTML = "";
    for (const value of choices) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = SHORT[personOf(value)] || value;
      select.appendChild(opt);
    }
    select.value = roomStartWith(roomId);
  }

  function closeRoom(fromHistory = false) {
    if (!fromHistory && history.state && history.state.room) {
      history.back();
      return;
    }
    flushRoomPos();
    state.roomRestorePending = false;
    state.activeRoom = null;
    $("room-screen").hidden = true;
    $("main-screen").hidden = false;
    renderChatList();
  }

  /* -------------------------------------------------------------- 폴링/데이터 */
  function stopPolling() {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
  }

  function startPolling() {
    stopPolling();
    state.timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh().catch(() => {});
    }, 15000);
    refresh().catch(() => {});
  }

  /* ------------------------------------------------- 로컬 피드 캐시(영구 보존)
     Render 무료 인스턴스가 재시작해 서버 메모리(/tmp)가 비어도,
     브라우저에 남긴 이전 대화 내역과 서버 최신 항목을 id 기준으로 병합해
     채팅 내역이 사라지지 않게 한다. (서버 항목 우선) */
  const FEED_CACHE_KEY = "ai_office_feed_cache_v1";
  const FEED_CACHE_MAX = 300;
  const FEED_CACHE_MESSAGE_CHARS = 1500;

  // 계정별로 따로 보관해 다른 계정으로 로그인해도 서로 섞이거나 덮어쓰지 않는다.
  function feedCacheKey() {
    return FEED_CACHE_KEY + (state.email ? `:${String(state.email).toLowerCase()}` : "");
  }

  function readFeedCache() {
    try {
      const raw = localStorage.getItem(feedCacheKey());
      if (!raw) return [];
      const data = JSON.parse(raw);
      if (!data || typeof data !== "object") return [];
      if ((data.email || "") !== (state.email || "")) return [];
      const items = Array.isArray(data.items) ? data.items : [];
      return items.filter((it) => it && it.id);
    } catch (err) {
      return [];
    }
  }

  function writeFeedCache(items) {
    try {
      // 12,000자 보고서 원문까지 그대로 캐시하면 저장 공간이 금방 찬다.
      // 표시에 필요한 앞부분만 남겨 내역이 사라지지 않게 한다.
      const slim = (it) => {
        const msg = typeof it.message === "string" ? it.message : "";
        if (msg.length <= FEED_CACHE_MESSAGE_CHARS) return it;
        return Object.assign({}, it, {
          message: msg.slice(0, FEED_CACHE_MESSAGE_CHARS) + " …",
        });
      };
      const rows = (items || [])
        .filter((it) => it && it.id)
        .slice(-FEED_CACHE_MAX)
        .map(slim);
      localStorage.setItem(
        feedCacheKey(),
        JSON.stringify({ v: 1, email: state.email || "", saved_at: new Date().toISOString(), items: rows })
      );
    } catch (err) { /* 저장 공간 부족 등은 무시 */ }
  }

  function feedSortKey(it) {
    return `${it.created_at || ""}|${String(it.turn_index || 0).padStart(3, "0")}`;
  }

  function mergeFeed(serverItems) {
    const server = (serverItems || []).filter((it) => it && it.id);
    const serverIds = new Set(server.map((it) => it.id));
    // 서버에 없는 로컬 내역. 아직 답을 기다리는 pending 항목은 서버가 정본이므로 제외.
    const onlyLocal = readFeedCache().filter((it) => !serverIds.has(it.id) && it.status !== "pending");
    if (onlyLocal.length) {
      // 지난 대화를 새 답변으로 오인해 안 읽음 배지가 뜨지 않도록 읽음 처리
      const seen = ensureSeenInitialized();
      let changed = false;
      for (const it of onlyLocal) {
        if (it.reply && !seen[it.id]) { seen[it.id] = 1; changed = true; }
      }
      if (changed) saveSeenMap(seen);
    }
    const merged = server.concat(onlyLocal);
    merged.sort((a, b) => {
      const ka = feedSortKey(a), kb = feedSortKey(b);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
    const out = merged.slice(-FEED_CACHE_MAX);
    writeFeedCache(out);
    return out;
  }

  /* ------------------------------------------- 대화방 마지막 읽은 위치(방별)
     방에 들어갈 때마다 맨 위가 아니라, 그 방에서 마지막으로 보고 있던
     메시지(기준 메시지 ID + 화면 안 위치)부터 다시 보이게 한다.
     메시지가 추가되거나 높이가 바뀌어도 기준 메시지를 찾아 같은 자리에 둔다. */
  const ROOM_POS_KEY = "ai_office_room_pos_v1";
  const ROOM_BOTTOM_PX = 90; // 맨 아래 근처(이 안이면 최신 메시지를 따라간다)

  // 계정별로 따로 보관해 다른 계정으로 로그인해도 서로 섞이지 않는다.
  function roomPosKey() {
    return ROOM_POS_KEY + (state.email ? `:${String(state.email).toLowerCase()}` : "");
  }

  function loadRoomPosMap() {
    try {
      const raw = localStorage.getItem(roomPosKey());
      const data = raw ? JSON.parse(raw) : null;
      return data && typeof data === "object" ? data : {};
    } catch (err) {
      return {};
    }
  }

  function saveRoomPosMap(map) {
    try {
      localStorage.setItem(roomPosKey(), JSON.stringify(map));
    } catch (err) { /* 저장 공간 부족 등은 무시 */ }
  }

  function loadRoomPos(roomId) {
    if (!roomId) return null;
    const rec = loadRoomPosMap()[roomId];
    if (!rec || typeof rec !== "object") return null;
    const id = rec.id === undefined || rec.id === null ? null : String(rec.id);
    const offset = Number(rec.offset);
    const scrollTop = Number(rec.scrollTop);
    if (id === null && !Number.isFinite(scrollTop)) return null;
    return {
      id,
      offset: Number.isFinite(offset) ? offset : 0,
      scrollTop: Number.isFinite(scrollTop) ? scrollTop : 0,
      atBottom: !!rec.atBottom,
      saved_at: rec.saved_at || null,
    };
  }

  function writeRoomPos(roomId, pos) {
    if (!roomId || !pos) return;
    const map = loadRoomPosMap();
    map[roomId] = pos;
    saveRoomPosMap(map);
  }

  // 피드에 보이는 첫 메시지(기준 메시지)와, 피드 위쪽 끝에서 떨어진 거리를 고른다.
  function pickRoomAnchor(entries, feedTop) {
    let visible = null;
    for (const entry of entries) {
      if (entry.bottom > feedTop + 1) { visible = entry; break; }
    }
    if (!visible && entries.length) visible = entries[entries.length - 1];
    if (!visible) return null;
    return { id: visible.id, offset: Math.round(visible.top - feedTop) };
  }

  // 피드 안의 메시지 요소들([data-item-id])의 화면 좌표를 모은다.
  function roomFeedEntries(feed) {
    const feedTop = feed.getBoundingClientRect().top;
    const entries = [];
    const nodes = feed.querySelectorAll("[data-item-id]");
    for (const node of nodes) {
      const rect = node.getBoundingClientRect();
      const id = node.dataset ? node.dataset.itemId : (node.getAttribute ? node.getAttribute("data-item-id") : null);
      if (!id) continue;
      entries.push({ id, top: rect.top, bottom: rect.bottom });
    }
    return { feedTop, entries };
  }

  function captureRoomPos(roomId) {
    const feed = $("room-feed");
    if (!feed || !roomId) return null;
    const { feedTop, entries } = roomFeedEntries(feed);
    if (!entries.length) return null;
    const maxScroll = Math.max(0, feed.scrollHeight - feed.clientHeight);
    const anchor = pickRoomAnchor(entries, feedTop);
    return {
      id: anchor ? anchor.id : null,
      offset: anchor ? anchor.offset : 0,
      scrollTop: Math.round(feed.scrollTop),
      atBottom: maxScroll - feed.scrollTop < ROOM_BOTTOM_PX,
      saved_at: Date.now(),
    };
  }

  // 저장한 기준 메시지를 찾아 같은 화면 위치로 되돌린다.
  // 기준 메시지가 사라졌으면 저장해 둔 scrollTop으로, 그것도 없으면 맨 아래로.
  function applyRoomPos(feed, pos) {
    if (!feed) return;
    const maxScroll = Math.max(0, feed.scrollHeight - feed.clientHeight);
    if (!pos) {
      feed.scrollTop = maxScroll;
      return;
    }
    if (pos.id) {
      const { feedTop, entries } = roomFeedEntries(feed);
      const match = entries.find((entry) => entry.id === pos.id);
      if (match) {
        const target = feed.scrollTop + (match.top - feedTop) - (Number(pos.offset) || 0);
        feed.scrollTop = Math.max(0, Math.min(maxScroll, Math.round(target)));
        return;
      }
    }
    if (Number.isFinite(Number(pos.scrollTop))) {
      feed.scrollTop = Math.max(0, Math.min(maxScroll, Math.round(Number(pos.scrollTop))));
      return;
    }
    feed.scrollTop = maxScroll;
  }

  let roomPosTimer = null;

  function flushRoomPos() {
    if (roomPosTimer) { clearTimeout(roomPosTimer); roomPosTimer = null; }
    if (!state.activeRoom || state.renderingFeed) return;
    const pos = captureRoomPos(state.activeRoom);
    if (pos) writeRoomPos(state.activeRoom, pos);
  }

  function scheduleRoomPosSave() {
    if (!state.activeRoom || state.renderingFeed) return;
    if (roomPosTimer) clearTimeout(roomPosTimer);
    roomPosTimer = setTimeout(() => {
      roomPosTimer = null;
      if (!state.activeRoom || state.renderingFeed) return;
      const pos = captureRoomPos(state.activeRoom);
      if (pos) writeRoomPos(state.activeRoom, pos);
    }, 160);
  }

  async function refresh() {
    const data = await api("/api/agent-chat/feed?limit=150");
    state.feed = mergeFeed(data.items || []);
    state.feedLoaded = true;
    render();
    checkAutoReply();
  }

  function personOf(source) {
    return SOURCE_PERSON[source] || "muse";
  }

  function roomOfThread(items) {
    const first = items[0];
    // 서버가 내려준 회의방(3인방 group3 / 2인방 duo-muse-dot)을 우선 따른다.
    const serverRoom = SERVER_ROOM[first.room];
    if (serverRoom) return serverRoom;
    // 참가자 구성만 있는 경우(이전 서버 응답)도 2인방을 알아본다.
    const parts = Array.isArray(first.participants) ? first.participants : null;
    if (parts && parts.length === 2 && parts.includes("agent-room") && parts.includes("dot")) {
      return "duo";
    }
    if ((first.max_turns || 1) > 1) return "group";
    const p = personOf(first.source);
    return p; // "dot" | "pickle" | "muse"
  }

  function participantsOfItem(item) {
    const list = item && Array.isArray(item.participants) ? item.participants : null;
    if (list && list.length) return list;
    return START_CHOICES; // 참가자 정보가 없는 이전 회의는 3인방
  }

  // ∞ 무한모드로 열린 회의인지(서버 상한 30턴).
  function isInfiniteThread(item) {
    return !!(item && (item.infinite || Number(item.max_turns) >= INFINITE_TURNS));
  }

  function totalLabel(item) {
    return isInfiniteThread(item) ? "∞" : String(item.max_turns || 1);
  }

  function groupThreads(items) {
    const map = new Map();
    for (const it of items) {
      const key = it.meeting_id || it.id;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(it);
    }
    const groups = [...map.values()].map((rows) =>
      rows.slice().sort((a, b) => (a.turn_index || 1) - (b.turn_index || 1))
    );
    groups.sort((a, b) => String(a[0].created_at || "").localeCompare(String(b[0].created_at || "")));
    return groups;
  }

  function parseMeeting(message) {
    const match = String(message || "").match(
      /^\[자동 회의\s+(\d+)\s*\/\s*(\d+)\]\s*주제:\s*([\s\S]*?)(?:\n{2,}|$)/
    );
    if (!match) return null;
    return { turn: Number(match[1]), max: Number(match[2]), topic: match[3].trim() };
  }

  function threadTopic(items) {
    const first = items[0];
    const parsed = parseMeeting(first.message);
    return first.topic || (parsed && parsed.topic) || first.message || "";
  }

  function fmtTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function fmtDay(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "short" });
  }

  /* ------------------------------------------------------------- 그리기 */
  function render() {
    if (!state.token) return;
    if (state.activeRoom) markRoomRead(state.activeRoom);
    renderChatList();
    if (state.activeRoom) renderRoom();
  }

  // 방 아이콘: 3인방은 앱 아이콘, 2인방은 뮤즈·닷츠 두 얼굴 콜라주, 1:1은 상대 아바타
  function roomAvatarEl(roomId) {
    const av = el("div", "k-avatar");
    let srcs;
    if (roomId === "group") {
      srcs = ["icon-192.png"];
    } else if (roomId === "duo") {
      srcs = ["avatar-muse.jpg", "avatar-dot.jpg"];
      av.classList.add("k-avatar-duo");
    } else {
      srcs = [(ROOM_META[roomId] || {}).avatar || "avatar-muse.jpg"];
    }
    for (const src of srcs) {
      const im = document.createElement("img");
      im.src = src;
      im.alt = (ROOM_META[roomId] || {}).title || "방";
      av.appendChild(im);
    }
    return av;
  }

  function renderChatList() {
    const list = $("chat-list");
    if (!list) return;
    const seenMap = ensureSeenInitialized();
    const threads = groupThreads(state.feed);
    const byRoom = { group: [], duo: [], dot: [], pickle: [], muse: [] };
    for (const th of threads) {
      const r = roomOfThread(th);
      if (byRoom[r]) byRoom[r].push(th);
    }

    let totalUnread = 0;
    const order = ["group", "duo", "dot", "pickle", "muse"];
    const rows = [];

    for (const roomId of order) {
      const meta = ROOM_META[roomId];
      const roomThreads = byRoom[roomId];
      const lastThread = roomThreads[roomThreads.length - 1];
      let preview = meta.defaultSub;
      let timeStr = "";
      let unreadCount = 0;

      if (lastThread) {
        const lastItems = lastThread;
        const replies = lastItems.filter((it) => it.reply);
        const lastReply = replies[replies.length - 1];
        const first = lastItems[0];
        if (lastReply) {
          preview = lastReply.status === "cancelled"
            ? "⏹ 회의를 중단했습니다"
            : `${SHORT[personOf(lastReply.source)]}: ${lastReply.reply}`;
          timeStr = fmtTime(lastReply.replied_at || first.created_at);
        } else {
          preview = threadTopic(lastItems);
          timeStr = fmtTime(first.created_at);
        }
        unreadCount = roomThreads.reduce(
          (acc, th) =>
            acc +
            th.filter((it) => it.reply && it.id && it.status !== "cancelled" && !seenMap[it.id])
              .length,
          0
        );
        totalUnread += unreadCount;
      }

      if (state.filter === "all" || meta.type === state.filter) {
        rows.push({ roomId, meta, preview, timeStr, unreadCount });
      }
    }

    if ($("nav-badge")) {
      $("nav-badge").hidden = totalUnread === 0;
      $("nav-badge").textContent = String(totalUnread);
    }

    list.innerHTML = "";
    for (const r of rows) {
      const btn = el("button", "chat-row");
      btn.appendChild(roomAvatarEl(r.roomId));

      const info = el("div", "k-info");
      const nameRow = el("div", "k-name-row");
      nameRow.appendChild(el("span", "k-name", r.meta.title));
      if (r.meta.count) nameRow.appendChild(el("span", "k-count", r.meta.count));
      info.appendChild(nameRow);
      info.appendChild(el("div", "chat-sub-2line", r.preview));
      btn.appendChild(info);

      const metaBox = el("div", "chat-meta");
      metaBox.appendChild(el("span", "chat-time", r.timeStr));
      if (r.unreadCount > 0) {
        metaBox.appendChild(el("span", "chat-unread", String(r.unreadCount)));
      }
      btn.appendChild(metaBox);

      btn.addEventListener("click", () => openRoom(r.roomId));
      list.appendChild(btn);
    }
  }

  function readLocalAttach(itemId) {
    if (!itemId) return null;
    try {
      const map = JSON.parse(localStorage.getItem("ai_office_attach_map") || "{}");
      return map[itemId] || null;
    } catch (e) {
      return null;
    }
  }

  function saveLocalAttach(itemId, items) {
    if (!itemId || !items || !items.length) return;
    try {
      const map = JSON.parse(localStorage.getItem("ai_office_attach_map") || "{}");
      map[itemId] = items.slice(0, 4).map((it) => ({
        name: it.name,
        dataUrl: it.dataUrl || null,
        chars: it.chars || 0,
      }));
      const keys = Object.keys(map);
      if (keys.length > 30) delete map[keys[0]];
      localStorage.setItem("ai_office_attach_map", JSON.stringify(map));
    } catch (e) { /* ignore */ }
  }

  function buildCopyPrompt(personKey, item, threadItems) {
    const roleDesc = {
      muse: "뮤즈(메타 뮤즈 · 기획/콘셉트/아이디어 담당)",
      dot: "닷츠(ChatGPT Dot · 실행/수치/데이터 검증 담당)",
      pickle: "피클(타로 · 일정/체크리스트/총괄 비서)",
    };
    const lines = [];
    const topic = threadTopic(threadItems || [item]);
    lines.push(`[안건] ${topic}`);
    const prior = (threadItems || []).filter((x) => x.reply);
    if (prior.length) {
      lines.push("\n[지금까지 나온 의견]");
      for (const p of prior) {
        const who = SHORT[personOf(p.source)] || "AI";
        lines.push(`- ${who}: ${p.reply}`);
      }
    }
    lines.push(`\n[요청] 당신은 ${roleDesc[personKey] || "AI 비서"}입니다. 위 내용에 이어서 핵심만 간결하게 답변해 주세요.`);
    return lines.join("\n");
  }

  async function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (e) { /* fallback */ }
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  let modalTargetItem = null;
  function openReplyModal(personKey, item) {
    modalTargetItem = item;
    const modal = $("reply-modal");
    const title = $("reply-modal-title");
    const ta = $("reply-modal-text");
    if (!modal || !ta) return;
    const whoName = (PEOPLE[personKey] && PEOPLE[personKey].name) || "AI";
    if (title) title.textContent = `${whoName} 답변 붙여넣기`;
    ta.value = "";
    modal.hidden = false;
    setTimeout(() => ta.focus(), 50);
  }

  function closeReplyModal() {
    modalTargetItem = null;
    if ($("reply-modal")) $("reply-modal").hidden = true;
  }

  /* 시작 전 확인창(30턴처럼 오래 걸리는 회의). 확인을 누르면 true, 취소면 false. */
  function askConfirm({ title, text, okLabel = "시작", cancelLabel = "취소" }) {
    const modal = $("confirm-modal");
    if (!modal) return Promise.resolve(window.confirm(`${title}\n\n${text}`));
    $("confirm-title").textContent = title;
    $("confirm-text").textContent = text;
    $("confirm-ok").textContent = okLabel;
    $("confirm-cancel").textContent = cancelLabel;
    modal.hidden = false;
    return new Promise((resolve) => {
      const finish = (value) => {
        modal.hidden = true;
        $("confirm-ok").removeEventListener("click", onOk);
        $("confirm-cancel").removeEventListener("click", onCancel);
        $("confirm-close").removeEventListener("click", onCancel);
        modal.removeEventListener("click", onBackdrop);
        document.removeEventListener("keydown", onKey);
        resolve(value);
      };
      const onOk = () => finish(true);
      const onCancel = () => finish(false);
      const onBackdrop = (event) => { if (event.target === modal) finish(false); };
      const onKey = (event) => { if (event.key === "Escape") finish(false); };
      $("confirm-ok").addEventListener("click", onOk);
      $("confirm-cancel").addEventListener("click", onCancel);
      $("confirm-close").addEventListener("click", onCancel);
      modal.addEventListener("click", onBackdrop);
      document.addEventListener("keydown", onKey);
      setTimeout(() => $("confirm-ok").focus(), 40);
    });
  }

  function typingBubble(personKey, item, threadItems) {
    const person = PEOPLE[personKey] || PEOPLE.muse;
    const row = el("div", "msg left typing-row");
    const av = el("div", "avatar");
    const img = document.createElement("img");
    img.src = person.avatar;
    img.alt = person.name;
    av.appendChild(img);
    row.appendChild(av);

    const body = el("div", "msg-body");
    body.appendChild(el("div", "name", person.name));
    const wrap = el("div", "bubble-wrap");
    const b = el("div", `bubble ${personKey} typing-bubble`);
    b.innerHTML = '<span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>';
    wrap.appendChild(b);
    wrap.appendChild(el("span", "msg-time typing-text", "대기 중..."));
    body.appendChild(wrap);

    if (item && item.id) {
      const actions = el("div", "manual-actions");
      const copyBtn = el("button", "manual-btn", "📋 질문 복사");
      copyBtn.type = "button";
      copyBtn.addEventListener("click", async () => {
        const ok = await copyToClipboard(buildCopyPrompt(personKey, item, threadItems));
        copyBtn.textContent = ok ? "✅ 복사됨!" : "복사 실패";
        setTimeout(() => { copyBtn.textContent = "📋 질문 복사"; }, 1600);
      });
      const pasteBtn = el("button", "manual-btn accent", "✏️ 답변 넣기");
      pasteBtn.type = "button";
      pasteBtn.addEventListener("click", () => openReplyModal(personKey, item));
      actions.appendChild(copyBtn);
      actions.appendChild(pasteBtn);
      body.appendChild(actions);
    }

    row.appendChild(body);
    if (item && item.id) row.dataset.itemId = String(item.id);
    return row;
  }

  /* ------------------------------------------- 진행 중 회의 상태줄 · ⏹ 중단 */
  function pendingInRoom(roomId) {
    const threads = groupThreads(state.feed).filter((th) => roomOfThread(th) === roomId);
    for (const th of threads) {
      for (const it of th) {
        if (it.status === "pending" && !it.reply) return { item: it, thread: th };
      }
    }
    return null;
  }

  function renderRoomStatus() {
    const box = $("room-live");
    const text = $("room-live-text");
    if (!box) return;
    const found = state.activeRoom ? pendingInRoom(state.activeRoom) : null;
    const meeting = found && (found.item.max_turns || 1) > 1 ? found.item : null;
    if (!meeting) {
      box.hidden = true;
      state.pendingMeetingId = null;
      return;
    }
    const who = SHORT[personOf(meeting.source)] || "AI";
    const suffix = isInfiniteThread(meeting) ? " · ∞ 무한" : "";
    if (text) {
      text.textContent = `⏳ ${who} ${meeting.turn_index}/${totalLabel(meeting)}턴 답변 대기 중${suffix}`;
    }
    state.pendingMeetingId = meeting.meeting_id || null;
    box.hidden = false;
  }

  async function stopMeeting() {
    if (!state.token || state.stopping) return;
    const btn = $("room-stop");
    let meetingId = state.pendingMeetingId;
    if (!meetingId) {
      const found = state.activeRoom ? pendingInRoom(state.activeRoom) : null;
      meetingId = found && found.item.meeting_id;
    }
    if (!meetingId) {
      renderRoomStatus();
      return;
    }
    state.stopping = true;
    if (btn) { btn.disabled = true; btn.textContent = "중단 중…"; }
    try {
      await api("/api/muse-chat/stop", { method: "POST", body: { meeting_id: meetingId } });
      // 켜둔 빠른 대답이 중단 뒤에 답을 올리지 않게 타이머를 정리한다.
      if (autoReplyTimer) { clearTimeout(autoReplyTimer); autoReplyTimer = null; }
      autoReplyingId = null;
      await refresh();
    } catch (err) {
      alert(err.message);
      await refresh().catch(() => {});
    } finally {
      state.stopping = false;
      if (btn) { btn.disabled = false; btn.textContent = "⏹ 중단"; }
      renderRoomStatus();
    }
  }

  function bubble(personKey, text, timeStr, itemId, domKey) {
    const person = PEOPLE[personKey] || PEOPLE.muse;
    const isMe = person.side === "right";
    const row = el("div", `msg ${isMe ? "right" : "left"}`);
    if (!isMe) {
      const av = el("div", "avatar");
      const img = document.createElement("img");
      img.src = person.avatar;
      img.alt = person.name;
      av.appendChild(img);
      row.appendChild(av);
    }
    const body = el("div", "msg-body");
    if (!isMe) body.appendChild(el("div", "name", person.name));
    const wrap = el("div", "bubble-wrap");
    const bEl = el("div", `bubble ${personKey}`);
    const localAtt = isMe ? readLocalAttach(itemId) : null;
    if (localAtt && localAtt.length) {
      for (const att of localAtt) {
        if (att.dataUrl) {
          const im = document.createElement("img");
          im.src = att.dataUrl;
          im.alt = att.name || "첨부 이미지";
          im.className = "bubble-img";
          bEl.appendChild(im);
        } else if (att.name) {
          const size = att.chars ? ` · ${Number(att.chars).toLocaleString()}자` : "";
          bEl.appendChild(el("div", "bubble-file", `📎 ${att.name}${size}`));
        }
      }
    }
    bEl.appendChild(document.createTextNode(text));
    wrap.appendChild(bEl);
    if (timeStr) wrap.appendChild(el("span", "msg-time", timeStr));
    body.appendChild(wrap);
    row.appendChild(body);
    // 마지막 읽은 위치를 기준 메시지 단위로 저장할 수 있게 요소 id를 붙인다.
    if (domKey) row.dataset.itemId = String(domKey);
    return row;
  }

  function renderRoom() {
    if (!state.activeRoom) return;
    renderRoomStatus();
    const feed = $("room-feed");
    if (!feed) return;

    const restoring = state.roomRestorePending;
    // 폴링으로 다시 그리기 전에 지금 보고 있던 자리를 기억해 둔다.
    let keep = null;
    if (!restoring && feed.querySelector("[data-item-id]")) {
      keep = captureRoomPos(state.activeRoom);
    }

    const threads = groupThreads(state.feed).filter((th) => roomOfThread(th) === state.activeRoom);
    const ackIds = new Set();

    state.renderingFeed = true;
    feed.innerHTML = "";
    // 회의실 배너는 피드 맨 위에 두어 메시지와 함께 스크롤되게 한다.
    if (roomBannerEl) feed.appendChild(roomBannerEl);

    if (!threads.length) {
      if (!state.feedLoaded) {
        // 첫 동기화를 기다리는 중에는 복원 표시를 남겨 둔다.
        feed.appendChild(el("p", "empty", "불러오는 중…"));
        requestAnimationFrame(() => { state.renderingFeed = false; });
        return;
      }
      state.roomRestorePending = false;
      const empty = state.activeRoom === "group"
        ? "단톡방이 열렸어요! 아래에서 첫 안건을 입력해 보세요."
        : state.activeRoom === "duo"
        ? "뮤즈·닷츠 2인방이에요. 아래에서 첫 안건을 입력하면 두 사람이 번갈아 토론해요."
        : `${ROOM_META[state.activeRoom].title}와의 1:1 대화방이에요. 메시지를 보내 보세요!`;
      feed.appendChild(el("p", "empty", empty));
      requestAnimationFrame(() => { state.renderingFeed = false; });
      return;
    }

    let lastDay = "";
    for (const items of threads) {
      const first = items[0];
      const day = fmtDay(first.created_at);
      const block = el("div", "thread-block");
      if (day && day !== lastDay) {
        block.appendChild(el("div", "thread-divider", day));
        lastDay = day;
      }

      // 내가 쓴 안건 말풍선은 1턴 답변과 같은 item id를 쓰므로 별도 키를 붙인다.
      block.appendChild(
        bubble("me", threadTopic(items), fmtTime(first.created_at), first.id, first.id ? `q:${first.id}` : "")
      );
      ackIds.add(first.id);

      const meeting = (first.max_turns || 1) > 1;
      if (!meeting) {
        const it = items[0];
        if (it.reply) {
          block.appendChild(bubble(personOf(it.source), it.reply, fmtTime(it.replied_at), it.id, it.id));
          ackIds.add(it.id);
        } else {
          block.appendChild(typingBubble(personOf(it.source), it, items));
        }
      } else {
        for (const it of items) {
          const who = personOf(it.source);
          if ((it.turn_index || 1) > 1) {
            const done = it.status === "done" && !!it.reply;
            const mark = it.status === "cancelled" ? "" : done ? " done" : "";
            block.appendChild(
              el("div", `relay-badge${mark}`, `🤝 회의 ${it.turn_index}/${totalLabel(it)} · ${SHORT[who]}`)
            );
          }
          if (it.status === "cancelled") {
            // 중단된 턴은 말풍선 대신 가운데 안내줄로 보여 준다.
            const notice = el("div", "room-cancel-notice", `⏹ 회의를 중단했습니다 · ${it.turn_index}/${totalLabel(it)}턴`);
            if (it.id) notice.dataset.itemId = String(it.id);
            block.appendChild(notice);
            ackIds.add(it.id);
          } else if (it.reply) {
            block.appendChild(bubble(who, it.reply, fmtTime(it.replied_at), it.id, it.id));
            ackIds.add(it.id);
          } else {
            block.appendChild(typingBubble(who, it, items));
          }
        }
      }
      feed.appendChild(block);
    }

    // 방에 처음 들어온 렌더: 저장해 둔 마지막 읽은 위치로 (기록이 없으면 맨 아래).
    // 폴링 갱신: 보던 자리를 그대로 유지하고, 맨 아래 근처였을 때만 새 메시지를 따라간다.
    if (restoring) {
      const saved = loadRoomPos(state.activeRoom);
      applyRoomPos(feed, saved);
      state.roomRestorePending = false;
    } else if (keep && keep.atBottom) {
      feed.scrollTop = feed.scrollHeight;
    } else if (keep) {
      applyRoomPos(feed, keep);
    }

    requestAnimationFrame(() => {
      state.renderingFeed = false;
      scheduleRoomPosSave();
    });
    ackShown(ackIds);
  }

  async function ackShown(ids) {
    if (!state.token) return;
    const byId = new Map(state.feed.map((it) => [it.id, it]));
    const targets = [...ids].filter((id) => {
      const it = byId.get(id);
      return it && !it.acked;
    });
    if (!targets.length || state.acking) return;
    state.acking = true;
    try {
      await api("/api/muse-chat/ack", { method: "POST", body: { ids: targets } });
      state.feed = state.feed.map((it) =>
        targets.includes(it.id) ? Object.assign({}, it, { acked: true }) : it
      );
      writeFeedCache(state.feed);
    } catch (err) { /* ignore */ }
    finally { state.acking = false; }
  }

  /* ------------------------------------------------------------- 자동 응답 */
  let autoReplyTimer = null;
  let autoReplyingId = null;

  function generateSmartReply(who, item) {
    const topic =
      (item.topic || "").trim() ||
      (item.message || "").replace(/^\[자동 회의.*?\]\s*주제:\s*/, "").split("\n")[0].trim() ||
      "해당 안건";
    const turn = item.turn_index || 1;
    const maxTurns = item.max_turns || 1;
    const isFinal = turn >= maxTurns;
    // 2인방(뮤즈·닷츠)에는 피클 발언이 없으므로 시연 답변도 두 사람 기준으로 쓴다.
    const duoRoom = !participantsOfItem(item).includes("pickle");

    if (maxTurns === 1) {
      if (who === "muse") return `네! '${topic}' 건 기획·아이디어 관점에서 바로 잡아봤어요.\n핵심 포인트를 짚어보면 타겟이 한눈에 끌리는 훅과 직관적인 흐름이 가장 중요합니다. 원하시면 초안이나 카피 몇 가지 바로 뽑아드릴게요!`;
      if (who === "dot") return `'${topic}' 건 실행 및 수치 관점에서 바로 검토했습니다.\n불필요한 공수를 줄이면서 핵심 지표만 빠르게 검증할 수 있는 단계별 실행안을 정리해 드릴까요?`;
      if (who === "pickle") return `네, '${topic}' 건 확인했어요!\n바로 실행하실 수 있게 일정이랑 체크리스트 정리해 드릴게요. 추가로 맞춰야 할 조건 있으시면 말씀해 주세요.`;
    }

    if (isFinal) {
      return demoFinalReport(topic, item);
    }

    if (who === "muse") {
      if (turn === 1) {
        return `[1라운드 · 기획 & 콘텐츠]\n'${topic}' 건의 요청은 "지금 성과를 다음 달 콘텐츠로 어떻게 이어갈지"입니다.\n1) 잘 된 유입 경로를 그대로 재사용하는 구성이 우선입니다.\n2) 정보형(Q&A)과 신뢰형(후기·과정)을 섞어야 이탈이 줄어듭니다.\n3) 디자인은 첫 3초에 핵심 문장이 보이게 잡는 편이 좋습니다.\n닷츠는 어떤 지표로 효과를 판단할지 짚어 주세요.`;
      }
      return `[2라운드 · 반론과 수정안]\n닷츠가 지적한 표본 부족은 인정합니다. 재사용 구성을 유지하되, 신규 시리즈는 2편만 먼저 만들어 반응을 보고 늘리는 쪽으로 수정안을 냅니다. ${duoRoom ? "닷츠가 정한 2주 측정 주기에 맞춰 제작 분량을 줄이면" : "피클의 일정안(주 1편)에 맞춰 촬영 분량도 줄이면"} 디자인 품질은 오히려 올라갑니다.`;
    } else if (who === "dot") {
      return `[${turn <= 3 ? "1라운드 · 수치 검증" : "2라운드 · 검증 반론"}]\n뮤즈의 구성안은 방향은 맞지만 판단 근거가 부족합니다.\n콘텐츠별로 노출·클릭·시청 지속률을 같은 기간으로 비교해야 하고, 1편당 제작 공수 대비 유입으로 계산해야 합니다.\n측정은 2주 단위로 끊고, 기준 미달이면 다음 편을 바꾸는 규칙을 미리 정해 두는 편이 안전합니다.`;
    } else if (who === "pickle") {
      return `[${turn <= 3 ? "1라운드 · 실행 계획" : "2라운드 · 현실 제약"}]\n일정은 주 1편, 촬영은 격주 2편 묶음으로 잡으면 제작 부담이 줄어듭니다.\n비용은 외주 편집 기준으로 1편당 단가를 먼저 확인하고, 3편 예산을 넘지 않게 상한을 두는 게 좋습니다.\n공수 대비 효과가 낮은 형식은 다음 달 과감히 빼는 조건을 붙입니다.`;
    }
    return `'${topic}' 건 검토 완료했습니다.`;
  }

  function demoFinalReport(topic, item) {
    const hasPickle = participantsOfItem(item).includes("pickle");
    const lines = [
      "[1. 최종 결론]",
      `'${topic}' 건은 새로 만들기보다 이미 반응이 나온 형식을 반복하면서 주 1편 속도를 지키는 쪽으로 정리했습니다.`,
      "",
      "[2. 쟁점별 의견 및 합의]",
      "- 형식: 뮤즈는 재사용 구성을, 닷츠는 지표 비교를 요구했습니다. 모두 '작게 먼저 검증'에 합의했습니다.",
      hasPickle
        ? "- 일정·비용: 피클의 주 1편안을 기준으로 하고, 편집 단가는 외주 견적 확인 후 확정하기로 했습니다."
        : "- 일정·비용: 두 사람이 2주 측정 주기와 편집 단가 확인을 나눠 맡기로 했습니다.",
      "- 이견 유지: 신규 시리즈 편수를 두고 의견이 갈려, 2편 먼저 제작하는 것으로 절충했습니다.",
      "",
      "[3. 바로 실행할 제안]",
      "- 1) 이번 주: 재사용 형식 2편 기획·촬영 — 담당·마감 확정",
      "- 2) 2주 뒤: 노출·클릭·지속률 비교 후 다음 2편 방향 결정",
      "- 3) 3편 예산 상한을 먼저 정하고 편집 단가 확인",
    ];
    return lines.join("\n");
  }

  async function checkAutoReply() {
    if (!state.autoReply || !state.token) return;
    const pendingItem = state.feed.find((it) => it.status === "pending" && !it.reply);
    if (!pendingItem) { autoReplyingId = null; return; }
    if (autoReplyingId === pendingItem.id) return;

    autoReplyingId = pendingItem.id;
    if (autoReplyTimer) clearTimeout(autoReplyTimer);

    autoReplyTimer = setTimeout(async () => {
      try {
        const who = personOf(pendingItem.source);
        const replyText = generateSmartReply(who, pendingItem);
        await api("/api/muse-chat/reply", {
          method: "POST",
          body: { id: pendingItem.id, reply: replyText },
        });
        autoReplyingId = null;
        await refresh();
      } catch (err) {
        autoReplyingId = null;
      }
    }, 2000);
  }

  /* ---------------------------------------------------------------- 이벤트 */
  function bind() {
    if ($("dev-login")) $("dev-login").addEventListener("click", devLogin);
    [$("btn-logout-friends"), $("btn-logout-chats")].forEach((b) => {
      if (b) b.addEventListener("click", logout);
    });

    // 대화방 스크롤 위치를 사용자가 움직일 때마다(잠깐 모아서) 저장한다.
    const feedEl = $("room-feed");
    if (feedEl) {
      feedEl.addEventListener("scroll", () => scheduleRoomPosSave(), { passive: true });
    }
    window.addEventListener("pagehide", flushRoomPos);

    document.querySelectorAll(".nav-btn").forEach((b) => {
      b.addEventListener("click", () => switchNav(b.dataset.nav));
    });

    document.querySelectorAll(".f-chip").forEach((b) => {
      b.addEventListener("click", () => {
        state.filter = b.dataset.filter;
        savePrefs();
        applyPrefs();
        renderChatList();
      });
    });

    document.querySelectorAll(".room-link").forEach((b) => {
      b.addEventListener("click", () => openRoom(b.dataset.room));
    });

    $("room-back").addEventListener("click", () => closeRoom(false));
    window.addEventListener("popstate", () => {
      if (state.activeRoom) closeRoom(true);
    });

    document.querySelectorAll(".turn-pill").forEach((b) => {
      b.addEventListener("click", () => {
        state.turns = Number(b.dataset.turns);
        savePrefs();
        applyPrefs();
      });
    });

    if ($("room-start-with")) {
      $("room-start-with").addEventListener("change", (event) => {
        const value = event.target.value;
        if (!START_CHOICES.includes(value)) return;
        state.startWith = value;
        savePrefs();
      });
    }

    const toggleAuto = () => {
      state.autoReply = !state.autoReply;
      savePrefs();
      applyPrefs();
      if (state.autoReply) checkAutoReply();
    };
    [$("btn-fast-friends"), $("btn-fast-chats"), $("toggle-auto")].forEach((b) => {
      if (b) b.addEventListener("click", toggleAuto);
    });

    if ($("room-stop")) $("room-stop").addEventListener("click", stopMeeting);

    /* ---------- 채팅방 입력창 & 플러스(+) 사진/파일 첨부 ---------- */
    let roomFiles = [];
    const roomInput = $("room-input");
    const roomFile = $("room-file");
    const roomPlus = $("room-plus");
    const roomSend = $("room-send");
    const roomPreview = $("room-attach-preview");

    function renderRoomAttach() {
      roomPreview.innerHTML = "";
      if (!roomFiles.length) { roomPreview.hidden = true; return; }
      roomPreview.hidden = false;
      roomFiles.forEach((f, idx) => {
        const chip = el("div", "attach-chip");
        if (f.dataUrl) {
          const im = document.createElement("img");
          im.src = f.dataUrl;
          im.alt = f.name;
          chip.appendChild(im);
        }
        let label = f.name;
        if (f.kind === "text") {
          label += f.text ? ` · ${f.chars.toLocaleString()}자 내용 포함` : " · 내용을 읽지 못함";
        }
        chip.appendChild(el("span", "", label));
        const rm = el("button", "", "×");
        rm.type = "button";
        rm.addEventListener("click", () => {
          roomFiles.splice(idx, 1);
          renderRoomAttach();
        });
        chip.appendChild(rm);
        roomPreview.appendChild(chip);
      });
    }

    function readThumb(file) {
      return new Promise((resolve) => {
        if (!file.type || !file.type.startsWith("image/")) {
          resolve({ kind: "file", name: file.name, dataUrl: null });
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => {
            const max = 420;
            let w = img.width, h = img.height;
            if (w > max || h > max) {
              if (w > h) { h = Math.round((h * max) / w); w = max; }
              else { w = Math.round((w * max) / h); h = max; }
            }
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            canvas.getContext("2d").drawImage(img, 0, 0, w, h);
            resolve({ kind: "image", name: file.name, dataUrl: canvas.toDataURL("image/jpeg", 0.78) });
          };
          img.onerror = () => resolve({ kind: "image", name: file.name, dataUrl: null });
          img.src = reader.result;
        };
        reader.onerror = () => resolve({ kind: "image", name: file.name, dataUrl: null });
        reader.readAsDataURL(file);
      });
    }

    /* 텍스트 기반 파일(.txt .md .csv .json .log 등)은 내용을 읽어 회의 본문에 싣는다.
       세 AI가 같은 보고서 원문을 보고 토론할 수 있게 하는 것이 목적이다. */
    function isTextFile(file) {
      const ext = (String(file.name || "").split(".").pop() || "").toLowerCase();
      if (TEXT_EXTENSIONS.has(ext)) return true;
      const type = String(file.type || "").toLowerCase();
      return type.startsWith("text/") || type === "application/json";
    }

    function decodeText(buffer) {
      let text = "";
      try { text = new TextDecoder("utf-8").decode(buffer); } catch (e) { text = ""; }
      const broken = (text.match(/\uFFFD/g) || []).length;
      if (broken > 0) {
        // 예전 한글 문서(CP949)에서 온 파일이면 euc-kr로 다시 읽는다.
        try {
          const alt = new TextDecoder("euc-kr").decode(buffer);
          if ((alt.match(/\uFFFD/g) || []).length < broken) text = alt;
        } catch (e) { /* ignore */ }
      }
      return text;
    }

    function readTextFile(file) {
      return new Promise((resolve) => {
        if (file.size > MAX_TEXT_FILE_BYTES) {
          resolve({ kind: "text", name: file.name, text: null, chars: 0, tooBig: true });
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const text = decodeText(reader.result).replace(/\r\n/g, "\n").trim();
          resolve({ kind: "text", name: file.name, text, chars: text.length });
        };
        reader.onerror = () =>
          resolve({ kind: "text", name: file.name, text: null, chars: 0, error: true });
        reader.readAsArrayBuffer(file);
      });
    }

    function readAttachment(file) {
      return isTextFile(file) ? readTextFile(file) : readThumb(file);
    }

    function buildFileBlocks() {
      let budget = FILE_CONTENT_BUDGET;
      const blocks = [];
      const notes = [];
      for (const f of roomFiles) {
        if (f.kind !== "text") continue;
        if (!f.text) {
          notes.push(`[파일: ${f.name} · 내용을 읽지 못해 이름만 전달]`);
          continue;
        }
        let body = f.text;
        let cut = "";
        if (body.length > budget) {
          body = body.slice(0, Math.max(0, budget));
          cut = `\n…(분량 제한으로 이하 생략, 전체 ${f.chars.toLocaleString()}자)`;
        }
        budget -= Math.min(f.chars, budget);
        blocks.push(`[첨부 파일: ${f.name} · ${f.chars.toLocaleString()}자]\n"""\n${body}${cut}\n"""`);
      }
      return { text: blocks.join("\n\n"), notes: notes.join(" ") };
    }

    roomPlus.addEventListener("click", () => {
      roomFile.value = "";
      roomFile.click();
    });

    roomFile.addEventListener("change", async () => {
      const picked = Array.from(roomFile.files || []).slice(0, 4);
      for (const f of picked) roomFiles.push(await readAttachment(f));
      renderRoomAttach();
    });

    async function sendFromRoom() {
      if (!state.token || state.sending || state.confirming) return;
      const rawText = roomInput.value.trim();
      if (!rawText && !roomFiles.length) {
        roomInput.focus();
        return;
      }
      const { text: fileBlocks, notes } = buildFileBlocks();
      const tags = roomFiles
        .filter((f) => f.kind !== "text")
        .map((f) => (f.dataUrl ? `[사진: ${f.name}]` : `[파일: ${f.name}]`))
        .join(" ");
      const fullMsg = [rawText, notes, fileBlocks, tags].filter(Boolean).join("\n\n");
      if (fullMsg.length > MAX_MESSAGE_CHARS) {
        alert(
          `메시지가 너무 깁니다(${fullMsg.length.toLocaleString()}자). ` +
          `최대 ${MAX_MESSAGE_CHARS.toLocaleString()}자까지 보낼 수 있어요.\n` +
          "텍스트 파일은 앞부분만 넣거나, 파일을 나눠서 보내 주세요."
        );
        return;
      }
      const savedAtt = roomFiles.slice();
      const infinite = state.turns >= INFINITE_TURNS;
      const isMeetingRoom = MEETING_ROOMS.includes(state.activeRoom);
      // 30턴(∞ 무한)은 바로 시작하지 않고 예상 시간을 보여 주고 한 번 확인한다.
      if (isMeetingRoom && infinite) {
        state.confirming = true;
        const ok = await askConfirm({
          title: "30턴 심층 분석",
          text: `30턴 심층 분석은 시간이 오래 걸릴 수 있어요(${formatMinutes(turnMinutes(INFINITE_TURNS))} 예상). 시작할까요?`,
          okLabel: "시작",
        });
        state.confirming = false;
        if (!ok) return;
      }

      roomSend.disabled = true;
      state.sending = true;
      try {
        let payload;
        if (isMeetingRoom) {
          const startWith = roomStartWith(state.activeRoom);
          const participants = ROOM_PARTICIPANTS[state.activeRoom];
          payload = infinite
            ? { message: fullMsg, infinite: true, start_with: startWith, participants }
            : { message: fullMsg, meeting_turns: state.turns, start_with: startWith, participants };
        } else {
          payload = { message: fullMsg, meeting_turns: 1, target: state.activeRoom };
        }
        const resp = await api("/api/muse-chat/send", { method: "POST", body: payload });
        // 메시지에 "닷츠부터"처럼 쓰면 서버가 그쪽을 첫 발언자로 정한다 → 화면 선택도 맞춘다.
        const serverStart = resp && resp.meeting && resp.meeting.start_with;
        const startChoices = roomStartChoices(state.activeRoom);
        if (serverStart && startChoices.includes(serverStart) && serverStart !== state.startWith) {
          state.startWith = serverStart;
          savePrefs();
          applyPrefs();
        }
        const itemId = resp && resp.item && resp.item.id;
        saveLocalAttach(itemId, savedAtt);
        roomInput.value = "";
        roomInput.style.height = "auto";
        roomFiles = [];
        renderRoomAttach();
        await refresh();
        const feed = $("room-feed");
        if (feed) feed.scrollTop = feed.scrollHeight;
      } catch (err) {
        alert(err.message);
      } finally {
        state.sending = false;
        roomSend.disabled = false;
      }
    }

    roomInput.addEventListener("input", () => {
      roomInput.style.height = "auto";
      roomInput.style.height = Math.min(roomInput.scrollHeight, 100) + "px";
    });
    roomInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendFromRoom();
      }
    });
    roomSend.addEventListener("click", sendFromRoom);

    if ($("reply-modal-close")) $("reply-modal-close").addEventListener("click", closeReplyModal);
    if ($("reply-modal-cancel")) $("reply-modal-cancel").addEventListener("click", closeReplyModal);
    if ($("reply-modal")) {
      $("reply-modal").addEventListener("click", (e) => {
        if (e.target === $("reply-modal")) closeReplyModal();
      });
    }
    if ($("reply-modal-submit")) {
      $("reply-modal-submit").addEventListener("click", async () => {
        if (!modalTargetItem || !state.token) return;
        const text = ($("reply-modal-text").value || "").trim();
        if (!text) { $("reply-modal-text").focus(); return; }
        const btn = $("reply-modal-submit");
        btn.disabled = true;
        try {
          await api("/api/muse-chat/reply", {
            method: "POST",
            body: { id: modalTargetItem.id, reply: text },
          });
          closeReplyModal();
          await refresh();
        } catch (err) {
          alert(err.message);
        } finally {
          btn.disabled = false;
        }
      });
    }

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && state.token) {
        refresh().catch(() => {});
      } else {
        flushRoomPos();
      }
    });
  }

  /* ------------------------------------------------------------------ 시작 */
  async function boot() {
    loadPrefs();
    bind();
    if (!BASE) {
      showLogin("config.js의 RELAY_BASE_URL이 비어 있습니다.");
      return;
    }
    const saved = readSession();
    if (saved) {
      state.token = saved.token;
      state.email = saved.email;
      showMain();
      return;
    }
    showLogin("");
  }

  boot();
})();
