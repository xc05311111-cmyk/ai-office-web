/* AI 비서실 웹 클라이언트 — 프레임워크 없이 동작. 비밀값은 담지 않는다. */
(() => {
  "use strict";

  const cfg = window.AI_OFFICE_CONFIG || {};
  const BASE = String(cfg.RELAY_BASE_URL || "").trim().replace(/\/+$/, "");

  const PEOPLE = {
    me: { name: "나", initial: "나", side: "right" },
    muse: { name: "메타 뮤즈", initial: "🎭", side: "left" },
    dot: { name: "챗GPT Dot", initial: "💠", side: "left" },
    pickle: { name: "피클", initial: "🥒", side: "left" },
  };
  const SHORT = { muse: "뮤즈", dot: "닷", pickle: "피클", me: "나" };
  const SOURCE_PERSON = { web: "muse", "agent-room": "muse", dot: "dot", pickle: "pickle" };
  const TARGET_LABEL = { muse: "메타 뮤즈", dot: "챗GPT Dot", pickle: "피클" };
  const OFFICE_POLL_MS = 25000;
  const ROOM_POLL_MS = 28000;
  const SK = {
    session: "ai_office_session",
    target: "ai_office_target",
    mode: "ai_office_mode",
    turns: "ai_office_turns",
    compact: "ai_office_compact",
  };

  const state = {
    token: null,
    email: null,
    tab: "office",
    target: "muse",
    mode: "single",
    turns: 6,
    compact: false,
    feed: [],
    timer: null,
    sending: false,
    acking: false,
    lastSync: null,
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
      throw new Error("릴레이에 연결하지 못했습니다. 주소·네트워크를 확인해 주세요.");
    }
    let data = {};
    try {
      data = await res.json();
    } catch (err) {
      data = {};
    }
    if (res.status === 401) {
      if (options.auth !== false && state.token) {
        clearSession();
        showLogin("세션이 만료되었습니다. 다시 로그인해 주세요.");
      }
      throw new Error(typeof data.detail === "string" ? data.detail : "로그인이 필요합니다.");
    }
    if (!res.ok) {
      const detail = data.detail;
      let message;
      if (typeof detail === "string") message = detail;
      else if (detail && detail.message) message = detail.message;
      else if (res.status === 429) message = "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.";
      else message = `요청 실패 (HTTP ${res.status})`;
      throw new Error(message);
    }
    return data;
  }

  /* -------------------------------------------------------------- 로그인 */
  function setLoginNote(text) {
    $("login-note").textContent = text || "";
  }

  function showLogin(note) {
    stopPolling();
    $("main-screen").hidden = true;
    $("login-screen").hidden = false;
    setLoginNote(note || "");
    if (!cfg.GOOGLE_CLIENT_ID) {
      $("dev-login-wrap").hidden = !cfg.DEV_LOGIN_EMAIL;
    }
    initLogin();
  }

  function showMain() {
    $("login-screen").hidden = true;
    $("main-screen").hidden = false;
    $("who").textContent = state.email || "";
    applyPrefs();
    switchTab(state.tab);
  }

  function loadGis() {
    return new Promise((resolve, reject) => {
      if (window.google && window.google.accounts && window.google.accounts.id) return resolve();
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Google 로그인 스크립트를 불러오지 못했습니다."));
      document.head.appendChild(script);
    });
  }

  let gisReady = false;
  async function initLogin() {
    if (!cfg.GOOGLE_CLIENT_ID) {
      setLoginNote("config.js에 GOOGLE_CLIENT_ID가 없습니다. 관리자 설정이 필요합니다.");
      $("dev-login-wrap").hidden = !cfg.DEV_LOGIN_EMAIL;
      return;
    }
    try {
      await loadGis();
    } catch (err) {
      setLoginNote(err.message);
      return;
    }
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
      setLoginNote(err.message + " (서버 ALLOW_INSECURE_DEV_AUTH=1 필요)");
    }
  }

  function logout() {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.disableAutoSelect();
    }
    clearSession();
    showLogin("");
  }

  /* ---------------------------------------------------------------- 설정 */
  function loadPrefs() {
    const target = localStorage.getItem(SK.target);
    if (target && TARGET_LABEL[target]) state.target = target;
    const mode = localStorage.getItem(SK.mode);
    if (mode === "meeting" || mode === "single") state.mode = mode;
    const turns = Number(localStorage.getItem(SK.turns) || 6);
    if ([3, 6, 9].includes(turns)) state.turns = turns;
    state.compact = localStorage.getItem(SK.compact) === "1";
  }

  function savePrefs() {
    localStorage.setItem(SK.target, state.target);
    localStorage.setItem(SK.mode, state.mode);
    localStorage.setItem(SK.turns, String(state.turns));
    localStorage.setItem(SK.compact, state.compact ? "1" : "0");
  }

  function applyPrefs() {
    document.querySelectorAll(".chip[data-target]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.target === state.target);
      btn.disabled = state.mode === "meeting";
    });
    document.querySelectorAll(".mode").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === state.mode);
    });
    const meeting = state.mode === "meeting";
    $("turn-pills").hidden = !meeting;
    document.querySelectorAll(".pill").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.turns) === state.turns);
    });
    const box = $("message");
    if (meeting) {
      box.placeholder = "회의 주제를 적어 주세요. 예: 2027년 4월 몰디브 리조트 3곳 추리기";
      $("send-hint").textContent = `자동 회의 ${state.turns}턴 · 뮤즈 → 닷 → 피클 순서로 이어집니다.`;
    } else {
      const placeholders = {
        muse: "메타 뮤즈에게 한 번 물어보세요. 예: 이번 주 병원 영상 소재 3개",
        dot: "챗GPT Dot에게 실행·수치 중심으로 물어보세요.",
        pickle: "피클에게 바로 처리할 일을 적어 주세요.",
      };
      box.placeholder = placeholders[state.target] || placeholders.muse;
      $("send-hint").textContent = `${TARGET_LABEL[state.target]}에게 한 번 묻고 한 번 답합니다.`;
    }
    $("compact").hidden = state.compact;
    $("restore").hidden = !state.compact;
  }

  /* ------------------------------------------------------------ 탭/폴링 */
  function switchTab(name) {
    state.tab = name === "room" ? "room" : "office";
    document.querySelectorAll(".tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === state.tab);
    });
    $("tab-office").hidden = state.tab !== "office";
    $("tab-room").hidden = state.tab !== "room";
    startPolling();
  }

  function stopPolling() {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
  }

  function startPolling() {
    stopPolling();
    const interval = state.tab === "office" ? OFFICE_POLL_MS : ROOM_POLL_MS;
    state.timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh().catch(() => {});
    }, interval);
    refresh().catch((err) => {
      if (state.token) setLoginNote(err.message);
    });
  }

  /* -------------------------------------------------------------- 데이터 */
  async function refresh() {
    const data = await api("/api/agent-chat/feed?limit=120");
    state.feed = data.items || [];
    state.lastSync = new Date();
    render();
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

  function personOf(source) {
    return SOURCE_PERSON[source] || "muse";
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

  function threadStatus(items) {
    if (items.some((it) => it.status === "pending")) return { text: "답변 대기", cls: "pending" };
    return { text: "완료", cls: "done" };
  }

  function fmtTime(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function fmtDay(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString("ko-KR", { month: "long", day: "numeric" });
  }

  /* ------------------------------------------------------------- 그리기 */
  function bubble(personKey, text, waiting) {
    const person = PEOPLE[personKey] || PEOPLE.muse;
    const row = el("div", `msg ${person.side === "right" ? "right" : "left"}`);
    row.appendChild(el("div", `avatar ${personKey}`, person.initial));
    const body = el("div", "msg-body");
    body.appendChild(el("div", "name", person.name));
    body.appendChild(el("div", `bubble ${waiting ? "waiting" : personKey}`, text));
    row.appendChild(body);
    return row;
  }

  function badge(text, done) {
    return el("div", `relay-badge${done ? " done" : ""}`, text);
  }

  function render() {
    if (!state.token) return;
    renderOffice();
    renderRoom();
  }

  function renderOffice() {
    const list = $("office-list");
    const threads = groupThreads(state.feed).slice().reverse();
    const ackIds = new Set();
    list.innerHTML = "";
    if (!threads.length) {
      list.appendChild(el("p", "empty", "아직 지시가 없습니다. 위에서 첫 질문을 보내 보세요."));
      $("office-sync").textContent = "25초마다 확인";
      return;
    }
    for (const items of threads) {
      const first = items[0];
      const meeting = (first.max_turns || 1) > 1;
      const replies = items.filter((it) => it.reply);
      const last = replies[replies.length - 1];
      const status = threadStatus(items);

      const card = el("div", "thread-card");
      const top = el("div", "thread-top");
      const who = personOf(first.source === "agent-room" ? "agent-room" : first.source);
      const tag = el("span", `who-tag ${meeting ? "muse" : who}`, meeting ? `🤝 회의 ${first.max_turns}턴` : TARGET_LABEL[who]);
      top.appendChild(tag);
      top.appendChild(el("span", `status-tag ${status.cls}`, `${status.text} · ${fmtTime(first.created_at)}`));
      card.appendChild(top);

      card.appendChild(el("h3", "thread-title", threadTopic(items)));
      if (last) {
        const box = el("div", "thread-reply");
        box.appendChild(el("span", "reply-who", `${PEOPLE[personOf(last.source)].name} · ${fmtTime(last.replied_at)}`));
        box.appendChild(document.createTextNode(last.reply.slice(0, 600)));
        card.appendChild(box);
        ackIds.add(last.id);
      } else {
        const whoWaiting = meeting ? "뮤즈" : TARGET_LABEL[who];
        card.appendChild(el("div", "thread-wait", `⏳ ${whoWaiting} 답변 기다리는 중`));
      }
      ackIds.add(first.id);
      list.appendChild(card);
    }
    $("office-sync").textContent = state.lastSync
      ? `25초마다 확인 · ${fmtTime(state.lastSync.toISOString())} 동기화`
      : "25초마다 확인";
    ackShown(ackIds);
  }

  function renderRoom() {
    const room = $("room-feed");
    const threads = groupThreads(state.feed);
    const ackIds = new Set();
    const atBottom = room.scrollHeight - room.scrollTop - room.clientHeight < 80;
    room.innerHTML = "";
    if (!threads.length) {
      room.appendChild(el("p", "empty", "아직 대화가 없습니다. 비서실 지시에서 첫 질문을 보내 보세요."));
      return;
    }
    for (const items of threads) {
      const first = items[0];
      const meeting = (first.max_turns || 1) > 1;
      const block = el("div", "thread-block");
      block.appendChild(el("div", "thread-divider", fmtDay(first.created_at)));

      block.appendChild(bubble("me", threadTopic(items)));
      ackIds.add(first.id);

      if (!meeting) {
        const item = items[0];
        if (item.reply) {
          block.appendChild(bubble(personOf(item.source), item.reply));
          ackIds.add(item.id);
        } else {
          block.appendChild(badge(`⏳ ${SHORT[personOf(item.source)]} 답변 기다리는 중`));
        }
        room.appendChild(block);
        continue;
      }

      if (state.compact) {
        const replies = items.filter((it) => it.reply);
        const last = replies[replies.length - 1];
        if (last) {
          block.appendChild(bubble(personOf(last.source), last.reply));
          ackIds.add(last.id);
        }
        const finished = items.every((it) => it.status === "done");
        block.appendChild(
          el(
            "div",
            "meta-line",
            `회의 ${items.length}/${first.max_turns}턴 · ${finished ? "완료" : "진행 중"}`
          )
        );
        room.appendChild(block);
        continue;
      }

      for (const item of items) {
        const who = personOf(item.source);
        if ((item.turn_index || 1) === 1) {
          if (item.reply) {
            block.appendChild(bubble(who, item.reply));
            ackIds.add(item.id);
          } else {
            block.appendChild(badge(`⏳ ${SHORT[who]} 답변 기다리는 중`));
          }
          continue;
        }
        const done = item.status === "done" && !!item.reply;
        block.appendChild(
          badge(
            `🤝 회의 ${item.turn_index}/${item.max_turns} · ${SHORT[who]}에게 ${done ? "전달 완료" : "전달 중"}`,
            done
          )
        );
        if (item.reply) {
          block.appendChild(bubble(who, item.reply));
          ackIds.add(item.id);
        }
      }
      room.appendChild(block);
    }
    if (atBottom) room.scrollTop = room.scrollHeight;
    ackShown(ackIds);
  }

  async function ackShown(ids) {
    if (!state.token) return;
    const byId = new Map(state.feed.map((it) => [it.id, it]));
    const targets = [...ids].filter((id) => {
      const item = byId.get(id);
      return item && !item.acked;
    });
    if (!targets.length || state.acking) return;
    state.acking = true;
    try {
      await api("/api/muse-chat/ack", { method: "POST", body: { ids: targets } });
      state.feed = state.feed.map((it) =>
        targets.includes(it.id) ? Object.assign({}, it, { acked: true }) : it
      );
    } catch (err) {
      /* ack 실패는 화면을 막지 않는다. 다음 동기화에서 다시 시도된다. */
    } finally {
      state.acking = false;
    }
  }

  /* ---------------------------------------------------------------- 전송 */
  async function send() {
    if (!state.token || state.sending) return;
    const box = $("message");
    const text = box.value.trim();
    if (!text) {
      box.focus();
      return;
    }
    const payload = { message: text };
    if (state.mode === "meeting") {
      payload.meeting_turns = state.turns;
    } else {
      payload.meeting_turns = 1;
      payload.target = state.target;
    }
    state.sending = true;
    $("send").disabled = true;
    try {
      await api("/api/muse-chat/send", { method: "POST", body: payload });
      box.value = "";
      await refresh();
    } catch (err) {
      $("send-hint").textContent = err.message;
      return;
    } finally {
      state.sending = false;
      $("send").disabled = false;
    }
    $("send-hint").textContent =
      state.mode === "meeting"
        ? `자동 회의 ${state.turns}턴이 시작되었습니다. 채팅방에서 이어지는 답을 보세요.`
        : `${TARGET_LABEL[state.target]}에게 전달했습니다.`;
  }

  /* ---------------------------------------------------------------- 이벤트 */
  function bind() {
    $("logout").addEventListener("click", logout);
    if ($("dev-login")) $("dev-login").addEventListener("click", devLogin);

    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll(".chip[data-target]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (state.mode === "meeting") return;
        state.target = btn.dataset.target;
        savePrefs();
        applyPrefs();
      });
    });

    document.querySelectorAll(".mode").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.mode = btn.dataset.mode;
        savePrefs();
        applyPrefs();
      });
    });

    document.querySelectorAll(".pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.turns = Number(btn.dataset.turns);
        savePrefs();
        applyPrefs();
      });
    });

    $("send").addEventListener("click", send);
    $("message").addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) send();
    });

    $("compact").addEventListener("click", () => {
      state.compact = true;
      savePrefs();
      applyPrefs();
      renderRoom();
    });
    $("restore").addEventListener("click", () => {
      state.compact = false;
      savePrefs();
      applyPrefs();
      renderRoom();
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && state.token) refresh().catch(() => {});
    });
  }

  /* ------------------------------------------------------------------ 시작 */
  async function boot() {
    loadPrefs();
    bind();
    if (!BASE) {
      showLogin("config.js의 RELAY_BASE_URL이 비어 있습니다. 관리자 설정이 필요합니다.");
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
