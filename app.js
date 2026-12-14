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
    dot: { title: "닷츠 (ChatGPT Dot)", count: "", defaultSub: "실행 · 수치 · 데이터 검증", type: "dm", avatar: "avatar-dot.jpg" },
    pickle: { title: "피클 (타로)", count: "", defaultSub: "일정 · 체크리스트 · 총괄 비서", type: "dm", avatar: "avatar-pickle.jpg" },
    muse: { title: "뮤즈 (메타 뮤즈)", count: "", defaultSub: "기획 · 콘텐츠 · 아이디어", type: "dm", avatar: "avatar-muse.jpg" },
  };

  const SK = {
    session: "ai_office_session",
    nav: "ai_office_nav",
    turns: "ai_office_turns",
    autoReply: "ai_office_auto_reply",
    filter: "ai_office_chat_filter",
  };

  const state = {
    token: null,
    email: null,
    nav: "friends",       // friends | chats
    filter: "all",        // all | group | dm
    activeRoom: null,     // null | group | dot | pickle | muse
    turns: 6,
    autoReply: false,
    feed: [],
    timer: null,
    sending: false,
    acking: false,
  };

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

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
    if (state.activeRoom) {
      $("main-screen").hidden = true;
      $("room-screen").hidden = false;
    } else {
      $("room-screen").hidden = true;
      $("main-screen").hidden = false;
    }
    applyPrefs();
    startPolling();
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
    const turns = Number(localStorage.getItem(SK.turns) || 6);
    if ([3, 6, 9].includes(turns)) state.turns = turns;
    state.autoReply = localStorage.getItem(SK.autoReply) === "1";
  }

  function savePrefs() {
    localStorage.setItem(SK.nav, state.nav);
    localStorage.setItem(SK.filter, state.filter);
    localStorage.setItem(SK.turns, String(state.turns));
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
    const autoText = state.autoReply ? "⚡ 빠른대답" : "⚡ 수동";
    [$("btn-fast-friends"), $("btn-fast-chats")].forEach((b) => {
      if (!b) return;
      b.textContent = autoText;
      b.classList.toggle("active", state.autoReply);
    });
    if ($("toggle-auto")) {
      $("toggle-auto").classList.toggle("active", state.autoReply);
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
    state.activeRoom = roomId;
    markRoomRead(roomId);
    if (!fromHistory && (!history.state || history.state.room !== roomId)) {
      try {
        history.pushState({ room: roomId }, "");
      } catch {}
    }
    const meta = ROOM_META[roomId] || ROOM_META.group;
    $("room-title").textContent = meta.title;
    $("room-count").textContent = meta.count || "";
    $("room-count").hidden = !meta.count;
    $("room-turns-wrap").hidden = roomId !== "group";
    $("room-banner").hidden = roomId !== "group";
    $("main-screen").hidden = true;
    $("room-screen").hidden = false;
    renderRoom();
    const feed = $("room-feed");
    if (feed) feed.scrollTop = feed.scrollHeight;
  }

  function closeRoom(fromHistory = false) {
    if (!fromHistory && history.state && history.state.room) {
      history.back();
      return;
    }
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
      const rows = (items || []).filter((it) => it && it.id).slice(-FEED_CACHE_MAX);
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

  async function refresh() {
    const data = await api("/api/agent-chat/feed?limit=150");
    state.feed = mergeFeed(data.items || []);
    render();
    checkAutoReply();
  }

  function personOf(source) {
    return SOURCE_PERSON[source] || "muse";
  }

  function roomOfThread(items) {
    const first = items[0];
    if ((first.max_turns || 1) > 1) return "group";
    const p = personOf(first.source);
    return p; // "dot" | "pickle" | "muse"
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

  function renderChatList() {
    const list = $("chat-list");
    if (!list) return;
    const seenMap = ensureSeenInitialized();
    const threads = groupThreads(state.feed);
    const byRoom = { group: [], dot: [], pickle: [], muse: [] };
    for (const th of threads) {
      const r = roomOfThread(th);
      if (byRoom[r]) byRoom[r].push(th);
    }

    let totalUnread = 0;
    const order = ["group", "dot", "pickle", "muse"];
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
          preview = `${SHORT[personOf(lastReply.source)]}: ${lastReply.reply}`;
          timeStr = fmtTime(lastReply.replied_at || first.created_at);
        } else {
          preview = threadTopic(lastItems);
          timeStr = fmtTime(first.created_at);
        }
        unreadCount = roomThreads.reduce(
          (acc, th) => acc + th.filter((it) => it.reply && it.id && !seenMap[it.id]).length,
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
      if (r.roomId === "group") {
        const av = el("div", "k-avatar");
        const im = document.createElement("img");
        im.src = "icon-192.png";
        av.appendChild(im);
        btn.appendChild(av);
      } else {
        const av = el("div", "k-avatar");
        const im = document.createElement("img");
        im.src = r.meta.avatar;
        av.appendChild(im);
        btn.appendChild(av);
      }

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

  function readLocalAttach(msgText) {
    try {
      const map = JSON.parse(localStorage.getItem("ai_office_attach_map") || "{}");
      return map[msgText] || null;
    } catch (e) {
      return null;
    }
  }

  function saveLocalAttach(msgText, items) {
    if (!items || !items.length) return;
    try {
      const map = JSON.parse(localStorage.getItem("ai_office_attach_map") || "{}");
      map[msgText] = items.slice(0, 4);
      const keys = Object.keys(map);
      if (keys.length > 20) delete map[keys[0]];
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
    return row;
  }

  function bubble(personKey, text, timeStr) {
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
    const localAtt = isMe ? readLocalAttach(text) : null;
    if (localAtt && localAtt.length) {
      for (const att of localAtt) {
        if (att.dataUrl) {
          const im = document.createElement("img");
          im.src = att.dataUrl;
          im.alt = att.name || "첨부 이미지";
          im.className = "bubble-img";
          bEl.appendChild(im);
        } else if (att.name) {
          bEl.appendChild(el("div", "bubble-file", `📎 ${att.name}`));
        }
      }
    }
    bEl.appendChild(document.createTextNode(text));
    wrap.appendChild(bEl);
    if (timeStr) wrap.appendChild(el("span", "msg-time", timeStr));
    body.appendChild(wrap);
    row.appendChild(body);
    return row;
  }

  function renderRoom() {
    if (!state.activeRoom) return;
    const feed = $("room-feed");
    const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 90;
    const threads = groupThreads(state.feed).filter((th) => roomOfThread(th) === state.activeRoom);
    const ackIds = new Set();

    feed.innerHTML = "";
    if (!threads.length) {
      const msg = state.activeRoom === "group"
        ? "단톡방이 열렸어요! 아래에서 첫 안건을 입력해 보세요."
        : `${ROOM_META[state.activeRoom].title}와의 1:1 대화방이에요. 메시지를 보내 보세요!`;
      feed.appendChild(el("p", "empty", msg));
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

      block.appendChild(bubble("me", threadTopic(items), fmtTime(first.created_at)));
      ackIds.add(first.id);

      const meeting = (first.max_turns || 1) > 1;
      if (!meeting) {
        const it = items[0];
        if (it.reply) {
          block.appendChild(bubble(personOf(it.source), it.reply, fmtTime(it.replied_at)));
          ackIds.add(it.id);
        } else {
          block.appendChild(typingBubble(personOf(it.source), it, items));
        }
      } else {
        for (const it of items) {
          const who = personOf(it.source);
          if ((it.turn_index || 1) > 1) {
            const done = it.status === "done" && !!it.reply;
            block.appendChild(
              el("div", `relay-badge${done ? " done" : ""}`, `🤝 회의 ${it.turn_index}/${it.max_turns} · ${SHORT[who]}`)
            );
          }
          if (it.reply) {
            block.appendChild(bubble(who, it.reply, fmtTime(it.replied_at)));
            ackIds.add(it.id);
          } else {
            block.appendChild(typingBubble(who, it, items));
          }
        }
      }
      feed.appendChild(block);
    }

    if (atBottom) feed.scrollTop = feed.scrollHeight;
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

    if (maxTurns === 1) {
      if (who === "muse") return `네! '${topic}' 건 기획·아이디어 관점에서 바로 잡아봤어요.\n핵심 포인트를 짚어보면 타겟이 한눈에 끌리는 훅과 직관적인 흐름이 가장 중요합니다. 원하시면 초안이나 카피 몇 가지 바로 뽑아드릴게요!`;
      if (who === "dot") return `'${topic}' 건 실행 및 수치 관점에서 바로 검토했습니다.\n불필요한 공수를 줄이면서 핵심 지표만 빠르게 검증할 수 있는 단계별 실행안을 정리해 드릴까요?`;
      if (who === "pickle") return `네, '${topic}' 건 확인했어요!\n바로 실행하실 수 있게 일정이랑 체크리스트 정리해 드릴게요. 추가로 맞춰야 할 조건 있으시면 말씀해 주세요.`;
    }

    if (who === "muse") {
      if (turn === 1) {
        return `[기획 & 콘셉트 방향]\n'${topic}' 건에 대해 핵심 기획 방향을 제시합니다.\n1. 타겟 사용자의 직관적인 공감을 이끌어내는 핵심 키워드 도출\n2. 불필요한 단계를 줄이고 전달력을 극대화하는 구성\n\n실행 타당성과 수치 측면은 닷츠가 검증해 주세요.`;
      }
      return `닷츠의 검증과 피클의 일정 플랜을 반영해 기획 디테일을 보완했습니다.\n사용자가 체감하는 가치를 전면에 배치하고 톤앤매너를 깔끔하게 정돈했습니다.`;
    } else if (who === "dot") {
      if (isFinal) {
        return `[실행 & 데이터 최종 검증]\n전체 논의를 종합한 실행 결론입니다.\n- 기술 타당성: 즉시 실행 가능\n- 리스크 관리: 단계별 분할 투입으로 비용 통제\n피클의 액션 플랜 1단계부터 착수하시면 됩니다.`;
      }
      return `[실행 타당성 & 수치 검증]\n뮤즈의 기획안을 리소스·수치 관점에서 검토했습니다.\n초기 세팅 공수를 줄이고 핵심 기능 위주로 빠르게 테스트하는 편이 유리합니다. 세부 일정은 피클이 이어받아 주세요.`;
    } else if (who === "pickle") {
      if (isFinal) {
        return `[최종 실행 플랜 & 결론]\n3자 회의를 통해 도출된 실행 체크리스트입니다.\n\n1. 핵심 기획안 및 디자인 확정 (뮤즈)\n2. 비용 및 리스크 한도 기준 적용 (닷츠)\n3. 1차 적용 후 실시간 모니터링 및 피드백 반영\n\n제가 곁에서 일정과 진행 상황을 꼼꼼히 챙기겠습니다!`;
      }
      return `[실무 일정 & 액션 플랜]\n뮤즈의 기획과 닷츠의 검증을 바탕으로 일정을 조율했습니다.\n1단계 세팅 테스트 → 2단계 적용 → 3단계 최적화 순으로 진행하면 됩니다. 뮤즈, 보완할 부분 있으면 말씀해 주세요.`;
    }
    return `'${topic}' 건 검토 완료했습니다.`;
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

    const toggleAuto = () => {
      state.autoReply = !state.autoReply;
      savePrefs();
      applyPrefs();
      if (state.autoReply) checkAutoReply();
    };
    [$("btn-fast-friends"), $("btn-fast-chats"), $("toggle-auto")].forEach((b) => {
      if (b) b.addEventListener("click", toggleAuto);
    });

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
        chip.appendChild(el("span", "", f.name));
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
          resolve({ name: file.name, dataUrl: null });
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
            resolve({ name: file.name, dataUrl: canvas.toDataURL("image/jpeg", 0.78) });
          };
          img.onerror = () => resolve({ name: file.name, dataUrl: null });
          img.src = reader.result;
        };
        reader.onerror = () => resolve({ name: file.name, dataUrl: null });
        reader.readAsDataURL(file);
      });
    }

    roomPlus.addEventListener("click", () => {
      roomFile.value = "";
      roomFile.click();
    });

    roomFile.addEventListener("change", async () => {
      const picked = Array.from(roomFile.files || []).slice(0, 4);
      for (const f of picked) roomFiles.push(await readThumb(f));
      renderRoomAttach();
    });

    async function sendFromRoom() {
      if (!state.token || state.sending) return;
      const rawText = roomInput.value.trim();
      if (!rawText && !roomFiles.length) {
        roomInput.focus();
        return;
      }
      const tags = roomFiles.map((f) => `[${f.dataUrl ? "사진" : "파일"}: ${f.name}]`).join(" ");
      const fullMsg = [rawText, tags].filter(Boolean).join("\n");
      const savedAtt = roomFiles.slice();

      roomSend.disabled = true;
      state.sending = true;
      try {
        saveLocalAttach(fullMsg, savedAtt);
        const payload = state.activeRoom === "group"
          ? { message: fullMsg, meeting_turns: state.turns }
          : { message: fullMsg, meeting_turns: 1, target: state.activeRoom };
        await api("/api/muse-chat/send", { method: "POST", body: payload });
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
      if (document.visibilityState === "visible" && state.token) refresh().catch(() => {});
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
