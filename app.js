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
    autoReply: "ai_office_auto_reply",
  };

  const state = {
    token: null,
    email: null,
    tab: "office",
    target: "muse",
    mode: "single",
    turns: 6,
    compact: false,
    autoReply: true,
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
    state.autoReply = localStorage.getItem(SK.autoReply) !== "0";
  }

  function savePrefs() {
    localStorage.setItem(SK.target, state.target);
    localStorage.setItem(SK.mode, state.mode);
    localStorage.setItem(SK.turns, String(state.turns));
    localStorage.setItem(SK.compact, state.compact ? "1" : "0");
    localStorage.setItem(SK.autoReply, state.autoReply ? "1" : "0");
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
    checkAutoReply();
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
  const AVATAR_IMG = {
    muse: "avatar-muse.jpg",
    dot: "avatar-dot.jpg",
    pickle: "avatar-pickle.jpg",
  };

  function typingBubble(personKey) {
    const person = PEOPLE[personKey] || PEOPLE.muse;
    const row = el("div", "msg left typing-row");
    if (AVATAR_IMG[personKey]) {
      const av = el("div", `avatar ${personKey} has-img`);
      const img = document.createElement("img");
      img.src = AVATAR_IMG[personKey];
      img.alt = person.name;
      av.appendChild(img);
      row.appendChild(av);
    } else {
      row.appendChild(el("div", `avatar ${personKey}`, person.initial));
    }
    const body = el("div", "msg-body");
    body.appendChild(el("div", "name", person.name));
    const wrap = el("div", "bubble-wrap");
    const b = el("div", `bubble ${personKey} typing-bubble`);
    b.innerHTML = '<span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>';
    wrap.appendChild(b);
    wrap.appendChild(el("span", "msg-time typing-text", "입력 중..."));
    body.appendChild(wrap);
    row.appendChild(body);
    return row;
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
    } catch (e) {
      /* quota exceeded ignore */
    }
  }

  function bubble(personKey, text, timeStr, waiting) {
    const person = PEOPLE[personKey] || PEOPLE.muse;
    const isMe = person.side === "right";
    const row = el("div", `msg ${isMe ? "right" : "left"}`);
    if (!isMe) {
      if (AVATAR_IMG[personKey]) {
        const av = el("div", `avatar ${personKey} has-img`);
        const img = document.createElement("img");
        img.src = AVATAR_IMG[personKey];
        img.alt = person.name;
        av.appendChild(img);
        row.appendChild(av);
      } else {
        row.appendChild(el("div", `avatar ${personKey}`, person.initial));
      }
    }
    const body = el("div", "msg-body");
    if (!isMe) {
      body.appendChild(el("div", "name", person.name));
    }
    const wrap = el("div", "bubble-wrap");
    const bEl = el("div", `bubble ${waiting ? "waiting" : personKey}`);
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
    if (timeStr) {
      wrap.appendChild(el("span", "msg-time", timeStr));
    }
    body.appendChild(wrap);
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

      block.appendChild(bubble("me", threadTopic(items), fmtTime(first.created_at)));
      ackIds.add(first.id);

      if (!meeting) {
        const item = items[0];
        if (item.reply) {
          block.appendChild(bubble(personOf(item.source), item.reply, fmtTime(item.replied_at)));
          ackIds.add(item.id);
        } else {
          block.appendChild(typingBubble(personOf(item.source)));
        }
        room.appendChild(block);
        continue;
      }

      if (state.compact) {
        const replies = items.filter((it) => it.reply);
        const last = replies[replies.length - 1];
        if (last) {
          block.appendChild(bubble(personOf(last.source), last.reply, fmtTime(last.replied_at)));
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
            block.appendChild(bubble(who, item.reply, fmtTime(item.replied_at)));
            ackIds.add(item.id);
          } else {
            block.appendChild(typingBubble(who));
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
          block.appendChild(bubble(who, item.reply, fmtTime(item.replied_at)));
          ackIds.add(item.id);
        } else {
          block.appendChild(typingBubble(who));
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
      switchTab("room");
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
        ? `자동 회의 ${state.turns}턴 전송 완료`
        : `${TARGET_LABEL[state.target]} 전송 완료`;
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
    const maxTurns = item.max_turns || 6;
    const isFinal = turn >= maxTurns;

    const t = topic.toLowerCase();
    let domainHint = "";
    if (t.includes("결혼") || t.includes("신혼") || t.includes("웨딩") || t.includes("몰디브")) {
      domainHint = "웨딩/신혼여행 일정과 예산 및 카드 할부 플랜을 핵심 축으로 ";
    } else if (t.includes("유튜브") || t.includes("영상") || t.includes("쇼츠") || t.includes("콘텐츠")) {
      domainHint = "유튜브 영상 기획과 시청 지속 시간, 썸네일 클릭률 관점에서 ";
    } else if (t.includes("x") || t.includes("트위터") || t.includes("수익화") || t.includes("노출")) {
      domainHint = "X 90일 검증 노출 및 타임라인 반응도와 첫 줄 훅 구성 관점에서 ";
    } else if (t.includes("치킨") || t.includes("배달") || t.includes("할인")) {
      domainHint = "배달앱 및 브랜드별 할인 쿠폰 조합과 실결제 혜택 위주로 ";
    } else if (t.includes("쌀먹") || t.includes("포인트") || t.includes("설문") || t.includes("이벤트")) {
      domainHint = "당첨 인원 수와 인증 절차, 시간 대비 포인트 적립 효율을 기준으로 ";
    }

    if (who === "muse") {
      if (turn === 1) {
        return `[기획 & 콘셉트 방향]\n'${topic}' 건에 대해 ${domainHint}초기 기획 방향을 제시합니다.\n1. 타겟 사용자의 실질적인 반응을 이끌어내는 핵심 콘셉트 확정\n2. 불필요한 단계를 줄이고 흥미와 전달력을 극대화하는 구성\n3. 초기 주목도를 높일 수 있는 스토리라인과 시각적 요소 구성\n\n실행 타당성과 데이터/수치 측면은 닷츠가 검증해 주시면 좋겠습니다.`;
      } else {
        return `닷츠의 현실적인 검토와 피클의 실행 일정 플랜을 반영해 기획 디테일을 보완했습니다.\n- 사용자가 체감하는 가치를 최우선으로 배치\n- 톤앤매너를 깔끔하고 완성도 높게 정돈\n- 다음 액션이 직관적으로 보이도록 정리 완료\n이 방향으로 콘텐츠와 디자인을 전개하면 효과적입니다.`;
      }
    } else if (who === "dot") {
      if (isFinal) {
        return `[실행 & 데이터 최종 검증]\n전체 회의 내용을 종합해 데이터와 실행 측면의 결론을 내립니다.\n- 기술 타당성: 표준 프로세스 기반으로 즉각 실행 가능\n- 리스크 관리: 불필요한 비용과 작업 공수를 사전 차단\n- 최종 판단: 피클의 액션 플랜 1단계부터 바로 착수 권장\n이상으로 실행 검증을 완료합니다.`;
      } else {
        return `[실행 타당성 & 수치 검증]\n뮤즈의 기획안을 바탕으로 기술 및 리소스 측면을 검토했습니다.\n- 예상 비용 및 소요 공수: 단계별 분할 진행으로 위험 최소화\n- 발생 가능한 병목: 초반 세팅 및 권한 설정 단계 집중 관리 필요\n- 수치 기준: 초기 전환 지표를 모니터링하며 점진적 확장\n세부 실행 체크리스트는 피클이 이어받아 주세요.`;
      }
    } else if (who === "pickle") {
      if (isFinal) {
        return `[최종 실행 플랜 & 실무 가이드]\n3자 회의를 통해 기획부터 기술 검증까지 종합된 결론입니다.\n\n📌 최종 액션 체크리스트:\n1. 뮤즈 기획안 기준 핵심 골자 및 디자인 확정\n2. 닷츠가 수립한 리스크 가이드라인 준수 및 비용 통제\n3. 1차 론칭 후 실시간 모니터링 및 즉시 피드백 반영\n\n제가 곁에서 일정과 작업 진행 상황을 꼼꼼히 챙기겠습니다!`;
      } else {
        return `[실무 일정 & 액션 플랜]\n뮤즈의 기획과 닷츠의 실행 분석을 종합해 실무 일정을 조율했습니다.\n- 1단계: 필수 요소 우선 세팅 및 1차 테스트 진행\n- 2단계: 핵심 기능 배포 및 사용자 반응 피드백 수렴\n- 3단계: 피드백 바탕으로 최적화 및 안정화\n뮤즈, 이 일정표에 맞춰 추가 보완점 있으면 말씀해 주세요.`;
      }
    }
    return `'${topic}' 건 검토 완료했습니다. 협의된 방향대로 차질 없이 진행하겠습니다.`;
  }

  async function checkAutoReply() {
    if (!state.autoReply || !state.token) return;
    const pendingItem = state.feed.find((it) => it.status === "pending" && !it.reply);
    if (!pendingItem) {
      autoReplyingId = null;
      return;
    }
    if (autoReplyingId === pendingItem.id) return;

    autoReplyingId = pendingItem.id;
    if (autoReplyTimer) clearTimeout(autoReplyTimer);

    // 2.2초 동안 타이핑 애니메이션(점 3개 깜빡임) 노출 후 응답 발송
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
    }, 2200);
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

    const autoBtn = $("toggle-auto");
    if (autoBtn) {
      const updateAutoBtn = () => {
        autoBtn.textContent = state.autoReply ? "⚡ 빠른 대답: 켜짐" : "⚡ 빠른 대답: 꺼짐";
        autoBtn.classList.toggle("active", state.autoReply);
      };
      updateAutoBtn();
      autoBtn.addEventListener("click", () => {
        state.autoReply = !state.autoReply;
        savePrefs();
        updateAutoBtn();
        if (state.autoReply) checkAutoReply();
      });
    }

    /* ---------- 채팅방 하단 카톡 입력창 & 플러스(+) 첨부 ---------- */
    let roomFiles = [];
    const roomInput = $("room-input");
    const roomFile = $("room-file");
    const roomPlus = $("room-plus");
    const roomSend = $("room-send");
    const roomPreview = $("room-attach-preview");

    function renderRoomAttach() {
      if (!roomPreview) return;
      roomPreview.innerHTML = "";
      if (!roomFiles.length) {
        roomPreview.hidden = true;
        return;
      }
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
            let w = img.width;
            let h = img.height;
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

    if (roomPlus && roomFile) {
      roomPlus.addEventListener("click", () => {
        roomFile.value = "";
        roomFile.click();
      });
      roomFile.addEventListener("change", async () => {
        const picked = Array.from(roomFile.files || []).slice(0, 4);
        for (const f of picked) {
          const item = await readThumb(f);
          roomFiles.push(item);
        }
        renderRoomAttach();
      });
    }

    async function sendFromRoom() {
      if (!state.token || state.sending || !roomInput) return;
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
        const payload = {
          message: fullMsg,
          meeting_turns: state.mode === "meeting" ? state.turns : 6,
        };
        await api("/api/muse-chat/send", { method: "POST", body: payload });
        roomInput.value = "";
        roomInput.style.height = "auto";
        roomFiles = [];
        renderRoomAttach();
        await refresh();
        const roomEl = $("room-feed");
        if (roomEl) roomEl.scrollTop = roomEl.scrollHeight;
      } catch (err) {
        alert(err.message);
      } finally {
        state.sending = false;
        roomSend.disabled = false;
      }
    }

    if (roomInput) {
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
    }
    if (roomSend) {
      roomSend.addEventListener("click", sendFromRoom);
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
