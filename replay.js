"use strict";

// ===========================================================================
// Replay popup + in-browser replay video maker.
//
// Flow: paste a code / attach a .hgr file -> the server decrypts it and says
// how many players started the game -> optional avatar image URL per player
// -> the server streams the decoded timeline down in chunks -> this file
// redraws the game screen frame by frame on a canvas (cards, turn timer,
// pot, event log, bell flashes and toasts, game-over panel), synthesizes the
// bell sounds, encodes H.264 + AAC with WebCodecs and muxes an MP4, which is
// then shown and downloaded automatically.
//
// Browsers without WebCodecs H.264 fall back to recording the canvas in real
// time with MediaRecorder (MP4 where supported, otherwise WebM).
//
// Relies on globals from app.js: $, el, t, LANG, toast, eventLine,
// translateServerError, apiUrl.
// ===========================================================================

(() => {
  const RW = 1280;
  const RH = 720;
  const HOLD_MS = 3500; // game-over panel stays on screen this long at the end
  const STEP_MS = 40; // 25fps during animations; static stretches are one long frame
  const FONT = '"Segoe UI", system-ui, -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif';
  const AVATAR_COLORS = ["#e0273f", "#3f86c6", "#5c9a2a", "#8657b8"];
  const C = {
    bg: "#123524",
    bg2: "#0d2a1b",
    panel: "#16391f",
    panel2: "#1d4527",
    ink: "#f3f7f0",
    dim: "#b9c9b6",
    accent: "#f4c542",
    red: "#e0273f",
    green: "#8bc63e",
    okToast: "#3a8a3f",
  };
  const FRUIT_IDS = ["strawberry", "lime", "banana", "plum", "grape", "watermelon"];
  const MAX_REPLAY_FILE = 512 * 1024;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  class Cancelled extends Error {}
  class EncoderStalled extends Error {}

  // Gives the browser a turn without setTimeout, which Chrome clamps to 1s+
  // (and later to once a minute) while the tab is hidden or covered.
  const yieldChannel = new MessageChannel();
  const yieldQueue = [];
  yieldChannel.port1.onmessage = () => {
    const r = yieldQueue.shift();
    if (r) r();
  };
  const yieldNow = () =>
    new Promise((r) => {
      yieldQueue.push(r);
      yieldChannel.port2.postMessage(0);
    });

  // An encoder that neither outputs nor errors for this long is treated as
  // hung (seen on some GPU/driver combos) and the next encoder is tried.
  const ENCODER_STALL_MS = 6000;

  // The server rounds frame times and turn deadlines separately, so a fresh
  // 15s turn can be stored as 15001ms; this slack keeps it reading "15".
  const TIMER_SLACK_MS = 50;
  const secsLeft = (dl, now) => Math.max(0, Math.ceil((dl - now - TIMER_SLACK_MS) / 1000));

  const rp = {
    code: "",
    fileBytes: null,
    info: null,
    busy: false,
    cancel: false,
    videoUrl: "",
    blob: null,
    fileName: "",
  };

  // ---------------------------------------------------------------- popup UI

  function showStep(name) {
    for (const s of ["input", "players", "progress", "done"]) {
      $("replay-step-" + s).classList.toggle("hidden", s !== name);
    }
  }

  function resetReplay() {
    rp.code = "";
    rp.fileBytes = null;
    rp.info = null;
    $("replay-code-input").value = "";
    $("replay-file-name").textContent = "";
    if (rp.videoUrl) URL.revokeObjectURL(rp.videoUrl);
    rp.videoUrl = "";
    rp.blob = null;
    $("replay-video").removeAttribute("src");
    showStep("input");
  }

  function openReplayModal() {
    if (!rp.busy && $("replay-step-done").classList.contains("hidden")) resetReplay();
    $("modal-replay").classList.remove("hidden");
  }

  function closeReplayModal() {
    if (rp.busy) rp.cancel = true; // closing mid-render cancels it
    $("replay-video").pause();
    $("modal-replay").classList.add("hidden");
  }

  $("btn-replay").title = t("replayOpenAria");
  $("btn-replay").addEventListener("click", openReplayModal);
  $("btn-replay-close").addEventListener("click", closeReplayModal);
  $("modal-replay").addEventListener("click", (e) => {
    if (e.target === $("modal-replay") && !rp.busy) closeReplayModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("modal-replay").classList.contains("hidden") && !rp.busy) closeReplayModal();
  });
  $("btn-replay-copy").title = t("replayCopyAria");
  $("btn-replay-file").title = t("replayFileAria");

  $("btn-replay-attach").addEventListener("click", () => $("input-replay-file").click());
  $("input-replay-file").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_REPLAY_FILE || file.size === 0) {
      toast(t("replayFileTooBig"));
      return;
    }
    rp.fileBytes = await file.arrayBuffer();
    $("replay-file-name").textContent = file.name;
    $("replay-code-input").value = "";
  });
  $("replay-code-input").addEventListener("input", () => {
    if ($("replay-code-input").value.trim()) {
      rp.fileBytes = null;
      $("replay-file-name").textContent = "";
    }
  });

  async function apiJSON(url, opts) {
    const res = await fetch(apiUrl(url), Object.assign({ cache: "no-store" }, opts || {}));
    let body = null;
    try {
      body = await res.json();
    } catch (e) {
      body = null;
    }
    if (!res.ok) {
      const err = new Error((body && body.error) || "this replay is damaged or invalid");
      err.name = "ServerMessage";
      err.status = res.status;
      throw err;
    }
    return body;
  }

  function formatDuration(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(s / 60);
    const r = s % 60;
    if (LANG === "ko") return m ? `${m}분 ${r}초` : `${r}초`;
    return m ? `${m}m ${r}s` : `${r}s`;
  }

  $("btn-replay-open").addEventListener("click", async () => {
    const text = $("replay-code-input").value.trim();
    if (!text && !rp.fileBytes) {
      toast(t("replayNeedInput"));
      return;
    }
    const btn = $("btn-replay-open");
    btn.disabled = true;
    try {
      const info = await apiJSON("/api/replay/open", {
        method: "POST",
        headers: { "Content-Type": rp.fileBytes ? "application/octet-stream" : "text/plain" },
        body: rp.fileBytes || text,
      });
      rp.info = info;
      rp.code = info.code;
      renderPlayerFields(info);
      showStep("players");
    } catch (e) {
      toast(e && e.name === "ServerMessage" ? translateServerError(e.message) : t("genericError"));
    } finally {
      btn.disabled = false;
    }
  });

  function renderPlayerFields(info) {
    const sum = $("replay-summary");
    sum.textContent = t("replaySummary", info.count, formatDuration(info.durationMs));
    if (info.expansion) sum.appendChild(el("span", "badge ext-badge", "Ext."));
    const wrap = $("replay-player-fields");
    wrap.innerHTML = "";
    info.players.forEach((name, i) => {
      const row = el("div", "rp-field");
      const av = el("div", "rp-avatar", (name || "?").slice(0, 1).toUpperCase());
      av.style.background = AVATAR_COLORS[i % AVATAR_COLORS.length];
      const main = el("div", "rp-main");
      const nameEl = el("div", "rp-name", name);
      if (info.verified && info.verified[i] && typeof verifiedBadge === "function") nameEl.appendChild(verifiedBadge());
      main.appendChild(nameEl);
      const input = el("input");
      input.type = "url";
      input.inputMode = "url";
      input.maxLength = 2048;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = t("replayImagePlaceholder");
      input.dataset.idx = String(i);
      main.appendChild(input);
      row.appendChild(av);
      row.appendChild(main);
      wrap.appendChild(row);
    });
  }

  $("btn-replay-back").addEventListener("click", () => showStep("input"));
  $("btn-replay-another").addEventListener("click", resetReplay);
  $("btn-replay-cancel").addEventListener("click", () => {
    rp.cancel = true;
  });
  $("btn-replay-download").addEventListener("click", () => {
    if (rp.blob) downloadBlob(rp.blob, rp.fileName);
  });

  function setProgress(frac, label) {
    const pct = Math.max(0, Math.min(100, Math.floor(frac * 100)));
    $("replay-progress-bar").style.width = pct + "%";
    $("replay-progress-pct").textContent = pct + "%";
    if (label) $("replay-progress-label").textContent = label;
  }

  function localStamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
  }

  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  $("btn-replay-render").addEventListener("click", async () => {
    if (rp.busy || !rp.code) return;
    const images = Array.from($("replay-player-fields").querySelectorAll("input")).map((i) => i.value.trim());
    rp.busy = true;
    rp.cancel = false;
    showStep("progress");
    setProgress(0, t("replayPreparing"));
    try {
      const job = await apiJSON("/api/replay/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: rp.code, images }),
      });
      const result = await makeVideo(job);
      if (!result) return;
      rp.blob = result.blob;
      rp.fileName = `halgal-replay-${localStamp()}.${result.ext}`;
      if (rp.videoUrl) URL.revokeObjectURL(rp.videoUrl);
      rp.videoUrl = URL.createObjectURL(result.blob);
      $("replay-video").src = rp.videoUrl;
      setProgress(1, t("replayDone"));
      showStep("done");
      downloadBlob(result.blob, rp.fileName);
      toast(t("replayDone"), "success");
    } catch (e) {
      if (e instanceof Cancelled) {
        showStep("players");
      } else {
        console.error(e);
        showStep("players");
        toast(e && e.name === "ServerMessage" ? translateServerError(e.message) : t("replayFailed"));
      }
    } finally {
      rp.busy = false;
    }
  });

  function checkCancel() {
    if (rp.cancel) throw new Cancelled("cancelled");
  }

  async function fetchChunk(token, i) {
    for (let attempt = 0; attempt < 6; attempt++) {
      checkCancel();
      const res = await fetch(apiUrl(`/api/replay/chunk?token=${encodeURIComponent(token)}&i=${i}`), { cache: "no-store" });
      if (res.status === 429 || res.status === 503) {
        await sleep(700 * (attempt + 1));
        continue;
      }
      let body = null;
      try {
        body = await res.json();
      } catch (e) {
        body = null;
      }
      if (!res.ok || !body) {
        const err = new Error((body && body.error) || "bad chunk");
        err.name = "ServerMessage";
        throw err;
      }
      return body.frames || [];
    }
    const err = new Error("slow down");
    err.name = "ServerMessage";
    throw err;
  }

  // ------------------------------------------------------------- timeline

  class Timeline {
    constructor(names) {
      this.names = names;
      this.frames = [];
      this.lines = [];
      this.idx = -1;
    }
    append(frames) {
      const nameOf = (i) => (i >= 0 && i < this.names.length ? this.names[i] : "?");
      for (const f of frames) {
        this.frames.push(f);
        this.lines.push(eventLine({ kind: f.k, playerId: f.p, card: f.c, potSize: f.n }, nameOf));
      }
    }
    get lastT() {
      return this.frames.length ? this.frames[this.frames.length - 1].t : 0;
    }
    // Index of the last frame at or before t. t only ever moves forward.
    seek(t) {
      while (this.idx + 1 < this.frames.length && this.frames[this.idx + 1].t <= t) this.idx++;
      return Math.max(0, this.idx);
    }
  }

  const BELL_KINDS = { bell_correct: true, bell_wrong: true };
  const FLIP_KINDS = { flip: true, timeout_flip: true };

  // Next moment worth drawing after t: the next event, animation steps right
  // after an event, the instant the turn timer's seconds digit changes, a
  // toast disappearing, or a 1s filler. Frames are variable-duration, so a
  // static table costs almost nothing in the video.
  function nextTime(tl, t, endT) {
    const i = tl.seek(t);
    const f = tl.frames[i];
    const cands = [t + 1000];
    if (tl.idx + 1 < tl.frames.length) cands.push(tl.frames[tl.idx + 1].t);
    if (f) {
      const since = t - f.t;
      const anim = BELL_KINDS[f.k] ? 520 : FLIP_KINDS[f.k] ? 120 : f.ov ? 400 : 0;
      if (since < anim) cands.push(t + STEP_MS);
      if (f.dl && !f.ov) {
        const left = secsLeft(f.dl, t);
        if (left > 0) cands.push(f.dl - TIMER_SLACK_MS - (left - 1) * 1000);
      }
      for (let j = i; j >= 0 && j > i - 40; j--) {
        const g = tl.frames[j];
        if (t - g.t > 1700) break;
        if (BELL_KINDS[g.k] && g.t + 1600 > t) cands.push(g.t + 1600);
      }
    }
    let n = Infinity;
    for (const c of cands) if (c > t + 8 && c < n) n = c;
    if (endT !== undefined) n = Math.min(n, endT);
    return Math.round(n);
  }

  // --------------------------------------------------------------- assets

  function loadImage(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function symbolImage(id, color, size) {
    const sym = document.getElementById(id);
    if (!sym) return Promise.resolve(null);
    const vb = sym.getAttribute("viewBox");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="${size}" height="${size}" style="color:${color}">${sym.innerHTML}</svg>`;
    return loadImage("data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg));
  }

  // Some older browsers taint a canvas when an SVG image is drawn on it,
  // which would make the frames unreadable for the encoder. Probe once and
  // fall back to plain shapes if so.
  function canvasStaysClean(img) {
    try {
      const c = document.createElement("canvas");
      c.width = c.height = 4;
      const x = c.getContext("2d");
      x.drawImage(img, 0, 0, 4, 4);
      x.getImageData(0, 0, 1, 1);
      return true;
    } catch (e) {
      return false;
    }
  }

  async function loadAssets(job) {
    const fruit = {};
    await Promise.all(
      FRUIT_IDS.map(async (f) => {
        fruit[f] = await symbolImage("fruit-" + f, "#000", 128);
      })
    );
    const bell = await symbolImage("icon-bell", "#3a2a00", 128);
    const clock = await symbolImage("icon-clock", C.dim, 64);
    const clockLow = await symbolImage("icon-clock", "#ffffff", 64);
    const probe = fruit.strawberry || bell;
    if (probe && !canvasStaysClean(probe)) {
      for (const k of Object.keys(fruit)) fruit[k] = null;
      return { fruit, bell: null, clock: null, clockLow: null, avatars: [], stripes: makeStripes() };
    }
    const avatars = await Promise.all((job.avatars || []).map((a) => (a ? loadImage(a) : Promise.resolve(null))));
    return { fruit, bell, clock, clockLow, avatars, stripes: makeStripes() };
  }

  function makeStripes() {
    const c = document.createElement("canvas");
    c.width = c.height = 17;
    const x = c.getContext("2d");
    x.fillStyle = "#1a4327";
    x.fillRect(0, 0, 17, 17);
    x.strokeStyle = "#245a34";
    x.lineWidth = 6;
    for (let k = -17; k <= 34; k += 17) {
      x.beginPath();
      x.moveTo(k, 17);
      x.lineTo(k + 17, 0);
      x.stroke();
    }
    return c;
  }

  // -------------------------------------------------------------- drawing

  function font(weight, px) {
    return `${weight} ${px}px ${FONT}`;
  }

  function rr(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function fitText(ctx, text, maxW) {
    if (ctx.measureText(text).width <= maxW) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(text.slice(0, mid) + "…").width <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return text.slice(0, lo) + "…";
  }

  // Discord-login check badge (same look as icon-verified in index.html),
  // drawn as a circle of diameter size whose left edge is at x, centred on cy.
  const VERIFIED_BLUE = "#5865f2";
  function drawVerified(ctx, x, cy, size) {
    const r = size / 2;
    const cx = x + r;
    const k = size / 24; // icon-verified's 24-unit viewBox
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r * (10 / 12), 0, Math.PI * 2);
    ctx.fillStyle = VERIFIED_BLUE;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx + (7.2 - 12) * k, cy + (12.4 - 12) * k);
    ctx.lineTo(cx + (10.4 - 12) * k, cy + (15.6 - 12) * k);
    ctx.lineTo(cx + (16.8 - 12) * k, cy + (9 - 12) * k);
    ctx.lineWidth = 2.6 * k;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#fff";
    ctx.stroke();
    ctx.restore();
  }

  // fillText(text) plus the badge after it when verified; text is fitted to
  // maxW including the badge. Left-aligned, alphabetic baseline at y.
  function fillName(ctx, text, verified, x, y, maxW, px) {
    const size = Math.round(px * 0.9);
    const extra = verified ? size + Math.round(px * 0.3) : 0;
    const shown = fitText(ctx, text, maxW - extra);
    ctx.fillText(shown, x, y);
    if (verified) drawVerified(ctx, x + ctx.measureText(shown).width + Math.round(px * 0.3), y - px * 0.35, size);
  }

  function pill(ctx, x, y, w, h, fill) {
    rr(ctx, x, y, w, h, h / 2);
    ctx.fillStyle = fill;
    ctx.fill();
  }

  const FRUIT_FALLBACK = { strawberry: "#e0273f", lime: "#8bc63e", banana: "#f6cf3e", plum: "#6b3fa0", grape: "#5747c9", watermelon: "#2f8f3a" };

  function drawFaceCard(ctx, A, card, x, y, w, h, scale) {
    ctx.save();
    if (scale !== 1) {
      ctx.translate(x + w / 2, y + h / 2);
      ctx.scale(scale, scale);
      ctx.translate(-(x + w / 2), -(y + h / 2));
    }
    ctx.shadowColor = "rgba(0,0,0,0.4)";
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 4;
    rr(ctx, x, y, w, h, 11);
    ctx.fillStyle = "#fbf6e8";
    ctx.fill();
    ctx.shadowColor = "transparent";
    const n = Math.max(1, Math.min(5, card.count));
    const s = Math.round(w * 0.31);
    const gap = 4;
    const rows = Math.ceil(n / 2);
    const gridW = 2 * s + gap;
    const gridH = rows * s + (rows - 1) * gap;
    const gx = x + (w - gridW) / 2;
    const gy = y + (h - gridH) / 2 - 5;
    const img = A.fruit[card.fruit];
    for (let i = 0; i < n; i++) {
      const fx = gx + (i % 2) * (s + gap);
      const fy = gy + Math.floor(i / 2) * (s + gap);
      if (img) {
        ctx.drawImage(img, fx, fy, s, s);
      } else {
        ctx.beginPath();
        ctx.arc(fx + s / 2, fy + s / 2, s * 0.4, 0, Math.PI * 2);
        ctx.fillStyle = FRUIT_FALLBACK[card.fruit] || "#888";
        ctx.fill();
      }
    }
    ctx.fillStyle = "#333";
    ctx.font = font(800, 16);
    ctx.textAlign = "right";
    ctx.textBaseline = "alphabetic";
    ctx.fillText("×" + card.count, x + w - 9, y + h - 9);
    ctx.restore();
  }

  function drawCardBack(ctx, A, x, y, w, h, hasCards) {
    ctx.save();
    rr(ctx, x, y, w, h, 9);
    ctx.fillStyle = ctx.createPattern(A.stripes, "repeat");
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = C.accent;
    ctx.stroke();
    ctx.textBaseline = "middle";
    ctx.font = font(800, 15);
    ctx.shadowColor = "rgba(0,0,0,0.6)";
    ctx.shadowBlur = 3;
    if (hasCards) {
      const wh = ctx.measureText("Hal").width;
      const wg = ctx.measureText("Gal").width;
      const sx = x + (w - wh - wg) / 2;
      ctx.textAlign = "left";
      ctx.fillStyle = C.accent;
      ctx.fillText("Hal", sx, y + h / 2);
      ctx.fillStyle = C.red;
      ctx.fillText("Gal", sx + wh, y + h / 2);
    } else {
      ctx.textAlign = "center";
      ctx.fillStyle = C.accent;
      ctx.fillText(t("cardBackEmpty"), x + w / 2, y + h / 2);
    }
    ctx.restore();
  }

  function drawAvatar(ctx, A, idx, name, cx, cy, r) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.closePath();
    const img = A.avatars[idx];
    if (img) {
      ctx.save();
      ctx.clip();
      ctx.drawImage(img, cx - r, cy - r, r * 2, r * 2);
      ctx.restore();
    } else {
      ctx.fillStyle = AVATAR_COLORS[idx % AVATAR_COLORS.length];
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.font = font(800, Math.round(r * 0.95));
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText((name || "?").slice(0, 1).toUpperCase(), cx, cy + 1);
    }
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.stroke();
    ctx.restore();
  }

  function drawSeat(ctx, S, f, i, x, y, w, h, now) {
    const A = S.assets;
    const seat = (f.s && f.s[i]) || { d: 0, f: 0 };
    const name = S.names[i] || "?";
    const turn = f.tu === i && !f.ov;
    ctx.save();
    if (seat.e) ctx.globalAlpha = 0.4;

    ctx.shadowColor = "rgba(0,0,0,0.35)";
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;
    rr(ctx, x, y, w, h, 18);
    ctx.fillStyle = C.panel;
    ctx.fill();
    ctx.shadowColor = "transparent";
    if (turn) {
      ctx.lineWidth = 3;
      ctx.strokeStyle = C.accent;
      ctx.stroke();
    }

    drawAvatar(ctx, A, i, name, x + 40, y + 44, 24);

    let badgeW = 0;
    if (seat.o > 0 && !seat.e) {
      ctx.font = font(700, 14);
      const label = `⏱ ${seat.o}/3`;
      badgeW = ctx.measureText(label).width + 16;
      pill(ctx, x + w - 14 - badgeW, y + 22, badgeW, 24, "rgba(224,39,63,0.18)");
      ctx.fillStyle = C.red;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(label, x + w - 14 - badgeW + 8, y + 34);
      badgeW += 8;
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.font = font(700, 21);
    ctx.fillStyle = C.ink;
    fillName(ctx, name, !!(S.verified && S.verified[i]), x + 76, y + 40, w - 80 - 14 - badgeW, 21);
    ctx.font = font(400, 15);
    ctx.fillStyle = C.dim;
    ctx.fillText(t("deckCount", seat.d), x + 76, y + 64);

    const bw = 70;
    const bh = 100;
    const fw = 104;
    const fh = 146;
    const gap = 16;
    const sx = x + (w - (bw + gap + fw)) / 2;
    const cy = y + 92;
    drawCardBack(ctx, A, sx, cy + (fh - bh) / 2, bw, bh, seat.d > 0);
    const fx = sx + bw + gap;
    if (seat.c) {
      let scale = 1;
      if (FLIP_KINDS[f.k] && f.p === i && now - f.t < 120) scale = 0.84 + 0.16 * ((now - f.t) / 120);
      drawFaceCard(ctx, A, seat.c, fx, cy, fw, fh, scale);
    } else {
      ctx.save();
      rr(ctx, fx, cy, fw, fh, 11);
      ctx.setLineDash([8, 6]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#2c5a3a";
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  function recentEvent(tl, i, t, kinds, within) {
    for (let j = i; j >= 0 && j > i - 40; j--) {
      const g = tl.frames[j];
      if (t - g.t > within) return null;
      if (kinds[g.k]) return g;
    }
    return null;
  }

  function drawScene(ctx, S, now) {
    const tl = S.tl;
    const i = tl.seek(now);
    const f = tl.frames[i];
    const nameOf = (k) => S.names[k] || "?";

    // background
    const g = ctx.createRadialGradient(RW / 2, -80, 60, RW / 2, 0, RW * 0.85);
    g.addColorStop(0, C.bg);
    g.addColorStop(1, C.bg2);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, RW, RH);

    // header: brand, replay/ext tags, turn indicator, timer
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.font = font(800, 34);
    const wHal = ctx.measureText("Hal").width;
    ctx.fillStyle = C.accent;
    ctx.fillText("Hal", 40, 62);
    ctx.fillStyle = C.red;
    ctx.fillText("Gal", 40 + wHal, 62);
    let tagX = 40 + wHal + ctx.measureText("Gal").width + 14;
    ctx.font = font(800, 13);
    const replayLabel = t("replayBadge");
    const rw = ctx.measureText(replayLabel).width + 20;
    pill(ctx, tagX, 38, rw, 26, C.red);
    ctx.fillStyle = "#fff";
    ctx.textBaseline = "middle";
    ctx.fillText(replayLabel, tagX + 10, 51.5);
    tagX += rw + 8;
    if (S.expansion) {
      const ew = ctx.measureText("Ext.").width + 20;
      pill(ctx, tagX, 38, ew, 26, "rgba(244,197,66,0.18)");
      ctx.fillStyle = C.accent;
      ctx.fillText("Ext.", tagX + 10, 51.5);
    }

    if (f) {
      let turnText = t("roundOver");
      if (!f.ov) turnText = f.tu >= 0 ? t("theirTurn", nameOf(f.tu)) : "";
      ctx.font = font(700, 26);
      ctx.fillStyle = C.accent;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(fitText(ctx, turnText, 520), RW / 2, 60);

      if (f.dl && !f.ov) {
        const left = secsLeft(f.dl, now);
        const low = left <= 5;
        pill(ctx, RW - 40 - 112, 30, 112, 42, low ? C.red : C.panel2);
        const icon = low ? S.assets.clockLow : S.assets.clock;
        if (icon) ctx.drawImage(icon, RW - 40 - 112 + 16, 41, 20, 20);
        ctx.font = font(800, 20);
        ctx.fillStyle = low ? "#fff" : C.dim;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(left + "s", RW - 40 - 112 + 44, 52);
      }
    }

    if (!f) return;

    // seats
    const n = S.names.length;
    const gap = 24;
    const seatW = Math.min(400, (RW - 80 - gap * (n - 1)) / n);
    const seatH = 262;
    const total = seatW * n + gap * (n - 1);
    const sx0 = (RW - total) / 2;
    for (let k = 0; k < n; k++) drawSeat(ctx, S, f, k, sx0 + k * (seatW + gap), 140, seatW, seatH, now);

    // pot banner
    if (f.pc) {
      ctx.font = font(800, 18);
      const num = String(f.pc);
      const rest = " " + t("potBannerSuffix");
      const wn = ctx.measureText(num).width;
      ctx.font = font(400, 18);
      const wr = ctx.measureText(rest).width;
      const px = (RW - wn - wr) / 2;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.font = font(800, 18);
      ctx.fillStyle = C.accent;
      ctx.fillText(num, px, 432);
      ctx.font = font(400, 18);
      ctx.fillStyle = C.dim;
      ctx.fillText(rest, px + wn, 432);
    }

    // event log (newest at the bottom, like the game)
    const lx = 40;
    const ly = 458;
    const lw = RW - 80 - 230;
    const lh = 240;
    rr(ctx, lx, ly, lw, lh, 18);
    ctx.fillStyle = C.panel;
    ctx.fill();
    const lines = [];
    for (let j = i; j >= 0 && lines.length < 7; j--) if (tl.lines[j]) lines.unshift(tl.lines[j]);
    ctx.font = font(400, 18);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    lines.forEach((line, k) => {
      const yy = ly + 24 + k * 32;
      ctx.fillStyle = k === lines.length - 1 ? C.ink : C.dim;
      ctx.fillText(fitText(ctx, line, lw - 40), lx + 20, yy);
      if (k < lines.length - 1) {
        ctx.fillStyle = C.panel2;
        ctx.fillRect(lx + 20, yy + 16, lw - 40, 1);
      }
    });

    // bell + ring flash
    const bx = RW - 40 - 100;
    const by = 578;
    const br = 92;
    const flash = recentEvent(tl, i, now, BELL_KINDS, 520);
    if (flash) {
      const p = Math.min(1, (now - flash.t) / 500);
      ctx.beginPath();
      ctx.arc(bx, by, br + 6 + 40 * p, 0, Math.PI * 2);
      ctx.fillStyle = flash.k === "bell_correct" ? `rgba(139,198,62,${0.85 * (1 - p)})` : `rgba(224,39,63,${0.85 * (1 - p)})`;
      ctx.fill();
    }
    ctx.save();
    ctx.beginPath();
    ctx.arc(bx, by + 7, br, 0, Math.PI * 2);
    ctx.fillStyle = "#a97a10";
    ctx.fill();
    const bg = ctx.createRadialGradient(bx - br * 0.3, by - br * 0.4, 6, bx, by, br);
    bg.addColorStop(0, "#ffe27a");
    bg.addColorStop(0.6, C.accent);
    bg.addColorStop(1, "#c98f10");
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.restore();
    if (S.assets.bell) ctx.drawImage(S.assets.bell, bx - 44, by - 44, 88, 88);

    // toast for the latest bell ring (like the in-game toast)
    const tev = recentEvent(tl, i, now, BELL_KINDS, 1600);
    if (tev) {
      const msg = tev.k === "bell_correct" ? t("bellCorrect", nameOf(tev.p), tev.n || 0) : t("bellWrong", nameOf(tev.p));
      ctx.font = font(700, 19);
      const text = fitText(ctx, msg, 900);
      const tw = ctx.measureText(text).width + 40;
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.35)";
      ctx.shadowBlur = 16;
      rr(ctx, (RW - tw) / 2, 86, tw, 44, 10);
      ctx.fillStyle = tev.k === "bell_correct" ? C.okToast : C.red;
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = "#fff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, RW / 2, 108.5);
    }

    // footer stamp
    ctx.font = font(400, 14);
    ctx.fillStyle = "rgba(185,201,182,0.7)";
    ctx.textAlign = "right";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(S.stamp, RW - 40, RH - 10);

    // game over panel
    if (f.ov) {
      const a = Math.min(1, (now - f.t) / 300);
      ctx.fillStyle = `rgba(0,0,0,${0.6 * a})`;
      ctx.fillRect(0, 0, RW, RH);
      ctx.save();
      ctx.globalAlpha = a;
      const pw = 560;
      const ph = 150 + 40 * n;
      const px = (RW - pw) / 2;
      const py = (RH - ph) / 2;
      ctx.shadowColor = "rgba(0,0,0,0.4)";
      ctx.shadowBlur = 24;
      rr(ctx, px, py, pw, ph, 18);
      ctx.fillStyle = C.panel;
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      ctx.font = font(800, 34);
      ctx.fillStyle = C.ink;
      const title = f.w >= 0 ? t("gameOverWinner", nameOf(f.w)) : t("gameOverNoWinner");
      ctx.fillText(fitText(ctx, title, pw - 60), RW / 2, py + 66);
      const order = (f.s || []).map((s, k) => ({ k, total: (s.d || 0) + (s.f || 0) }));
      order.sort((x, y) => y.total - x.total);
      ctx.font = font(400, 22);
      ctx.textAlign = "left";
      order.forEach((o, r) => {
        const name = nameOf(o.k);
        const line = `${r + 1}.  ${t("scoreLine", name, o.total)}`;
        ctx.fillStyle = r === 0 ? C.accent : C.ink;
        const ly = py + 118 + r * 40;
        if (S.verified && S.verified[o.k]) {
          // "1.  name" [badge] ": 12 cards" - scoreLine starts with the name in both languages.
          const head = `${r + 1}.  ${name}`;
          const tail = line.slice(head.length);
          const size = 20;
          const headShown = fitText(ctx, head, pw - 100 - size - 9 - ctx.measureText(tail).width);
          ctx.fillText(headShown, px + 60, ly);
          const bx = px + 60 + ctx.measureText(headShown).width + 6;
          drawVerified(ctx, bx, ly - 8, size);
          ctx.fillText(tail, bx + size + 3, ly);
        } else {
          ctx.fillText(fitText(ctx, line, pw - 100), px + 60, ly);
        }
      });
      ctx.restore();
    }
  }

  // ------------------------------------------------------------ bell audio

  // Same inharmonic partials as playBellDing/playBellThud in app.js,
  // synthesized straight into sample buffers (no audio graph needed).
  const CHIMES = {
    bell_correct: { f: 1300, dur: 0.9, partials: [[1, 0.3], [2.4, 0.12], [3.8, 0.06]] },
    bell_wrong: { f: 260, dur: 0.35, partials: [[1, 0.25], [1.8, 0.08]] },
  };

  function synthBells(buf, offset, sr, bells) {
    const n = buf.length;
    for (const b of bells) {
      const ch = CHIMES[b.k];
      const s0 = Math.round((b.t / 1000) * sr);
      const len = Math.round(ch.dur * sr);
      const from = Math.max(offset, s0);
      const to = Math.min(offset + n, s0 + len);
      if (from >= to) continue;
      for (const [mult, peak] of ch.partials) {
        const w = 2 * Math.PI * ch.f * mult;
        const k = Math.log(0.001 / peak) / (ch.dur - 0.005);
        for (let s = from; s < to; s++) {
          const tt = (s - s0) / sr;
          const env = tt < 0.005 ? (peak * tt) / 0.005 : peak * Math.exp(k * (tt - 0.005));
          buf[s - offset] += env * Math.sin(w * tt);
        }
      }
    }
    for (let s = 0; s < n; s++) {
      if (buf[s] > 1) buf[s] = 1;
      else if (buf[s] < -1) buf[s] = -1;
    }
  }

  function toBytes(desc) {
    if (!desc) return null;
    if (desc instanceof ArrayBuffer) return new Uint8Array(desc.slice(0));
    return new Uint8Array(desc.buffer.slice(desc.byteOffset, desc.byteOffset + desc.byteLength));
  }

  async function encodeAudio(bells, endMs, onProgress) {
    if (!window.AudioEncoder || !window.AudioData) return null;
    const SR = 48000;
    const cfg = { codec: "mp4a.40.2", sampleRate: SR, numberOfChannels: 1, bitrate: 96000 };
    try {
      const sup = await AudioEncoder.isConfigSupported(cfg);
      if (!sup || !sup.supported) return null;
    } catch (e) {
      return null;
    }
    const samples = [];
    let asc = null;
    let failed = false;
    const act = { error: null, last: performance.now(), wake: null };
    const poke = () => {
      act.last = performance.now();
      if (act.wake) {
        const w = act.wake;
        act.wake = null;
        w();
      }
    };
    const enc = new AudioEncoder({
      output: (chunk, meta) => {
        const b = new Uint8Array(chunk.byteLength);
        chunk.copyTo(b);
        samples.push(b);
        if (!asc && meta && meta.decoderConfig && meta.decoderConfig.description) asc = toBytes(meta.decoderConfig.description);
        poke();
      },
      error: () => {
        failed = true;
        poke();
      },
    });
    if (enc.addEventListener) enc.addEventListener("dequeue", poke);
    try {
      enc.configure(cfg);
      const total = Math.ceil((endMs / 1000) * SR);
      const BLOCK = 9600;
      for (let off = 0; off < total; off += BLOCK) {
        checkCancel();
        if (failed) break;
        const n = Math.min(BLOCK, total - off);
        const buf = new Float32Array(n);
        synthBells(buf, off, SR, bells);
        const ad = new AudioData({ format: "f32", sampleRate: SR, numberOfFrames: n, numberOfChannels: 1, timestamp: Math.round((off / SR) * 1e6), data: buf });
        enc.encode(ad);
        ad.close();
        await waitForEncoder(enc, act, 8);
        if ((off / BLOCK) % 25 === 0) {
          onProgress(off / total);
          await yieldNow();
        }
      }
      await flushEncoder(enc, act);
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      failed = true;
    } finally {
      try {
        enc.close();
      } catch (e) {
        /* already closed */
      }
    }
    if (failed || samples.length === 0) return null;
    // AAC-LC, 48kHz, mono AudioSpecificConfig if the encoder didn't give one.
    return { samples, asc: asc || new Uint8Array([0x11, 0x88]), sampleRate: SR, channels: 1 };
  }

  // ----------------------------------------------------------- MP4 muxer
  // Minimal non-fragmented MP4: ftyp + mdat (all video samples, then all
  // audio samples) + moov. Video uses a 1ms timescale with per-sample
  // durations (variable frame rate); audio is AAC, 1024 samples per frame.

  function mp4Mux(video, audio) {
    const te = new TextEncoder();
    const u32 = (n) => {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, n >>> 0);
      return b;
    };
    const u16 = (n) => {
      const b = new Uint8Array(2);
      new DataView(b.buffer).setUint16(0, n);
      return b;
    };
    const u8 = (...xs) => new Uint8Array(xs);
    const str = (s) => te.encode(s);
    const zeros = (n) => new Uint8Array(n);
    const cat = (parts) => {
      let len = 0;
      for (const p of parts) len += p.length;
      const o = new Uint8Array(len);
      let off = 0;
      for (const p of parts) {
        o.set(p, off);
        off += p.length;
      }
      return o;
    };
    const box = (type, ...parts) => {
      const body = cat(parts);
      return cat([u32(body.length + 8), str(type), body]);
    };
    const full = (type, ver, flags, ...parts) => box(type, u8(ver, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255), ...parts);
    const u32arr = (arr) => {
      const b = new Uint8Array(arr.length * 4);
      const dv = new DataView(b.buffer);
      for (let i = 0; i < arr.length; i++) dv.setUint32(i * 4, arr[i] >>> 0);
      return b;
    };
    const MATRIX = u32arr([0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000]);
    const stts = (durs) => {
      const flat = [];
      for (const d of durs) {
        if (flat.length && flat[flat.length - 1] === d) flat[flat.length - 2]++;
        else flat.push(1, d);
      }
      return full("stts", 0, 0, u32(flat.length / 2), u32arr(flat));
    };
    const stsc = (n) => full("stsc", 0, 0, u32(1), u32arr([1, n, 1]));
    const stsz = (sizes) => full("stsz", 0, 0, u32(0), u32(sizes.length), u32arr(sizes));
    const stco = (off) => full("stco", 0, 0, u32(1), u32(off));
    const dinf = () => box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1)));
    const tkhd = (id, dur, isAudio, w, h) =>
      full("tkhd", 0, 3, u32(0), u32(0), u32(id), u32(0), u32(dur), zeros(8), u16(0), u16(0), u16(isAudio ? 0x0100 : 0), u16(0), MATRIX, u32(w * 65536), u32(h * 65536));
    const mdhd = (ts, dur) => full("mdhd", 0, 0, u32(0), u32(0), u32(ts), u32(dur), u16(0x55c4), u16(0));
    const hdlr = (type, name) => full("hdlr", 0, 0, u32(0), str(type), zeros(12), str(name), u8(0));

    const ftyp = box("ftyp", str("isom"), u32(0x200), str("isom"), str("iso2"), str("avc1"), str("mp41"));

    // video sample table
    const vs = video.samples.slice().sort((a, b) => a.ts - b.ts);
    const vSizes = vs.map((s) => s.data.length);
    const vDur = vs.map((s, i) => {
      const next = i + 1 < vs.length ? vs[i + 1].ts / 1000 : video.endMs;
      return Math.max(1, Math.round(next - s.ts / 1000));
    });
    const vTotal = vDur.reduce((a, b) => a + b, 0);
    const keys = [];
    vs.forEach((s, i) => s.key && keys.push(i + 1));
    const vBytes = vSizes.reduce((a, b) => a + b, 0);
    const aBytes = audio ? audio.samples.reduce((a, b) => a + b.length, 0) : 0;
    const dataStart = ftyp.length + 8;

    const avc1 = box(
      "avc1",
      zeros(6),
      u16(1),
      zeros(16),
      u16(video.width),
      u16(video.height),
      u32(0x00480000),
      u32(0x00480000),
      u32(0),
      u16(1),
      zeros(32),
      u16(0x18),
      u16(0xffff),
      box("avcC", video.avcC)
    );
    const vtrak = box(
      "trak",
      tkhd(1, vTotal, false, video.width, video.height),
      box(
        "mdia",
        mdhd(1000, vTotal),
        hdlr("vide", "VideoHandler"),
        box(
          "minf",
          full("vmhd", 0, 1, zeros(8)),
          dinf(),
          box("stbl", full("stsd", 0, 0, u32(1), avc1), stts(vDur), full("stss", 0, 0, u32(keys.length), u32arr(keys)), stsc(vs.length), stsz(vSizes), stco(dataStart))
        )
      )
    );

    let atrak = null;
    let aMovieDur = 0;
    if (audio) {
      const desc = (tag, body) => cat([u8(tag, body.length), body]);
      const esds = full(
        "esds",
        0,
        0,
        desc(3, cat([u16(1), u8(0), desc(4, cat([u8(0x40, 0x15, 0, 0, 0), u32(0), u32(96000), desc(5, audio.asc)])), desc(6, u8(2))]))
      );
      const mp4a = box("mp4a", zeros(6), u16(1), zeros(8), u16(audio.channels), u16(16), u16(0), u16(0), u32(audio.sampleRate * 65536), esds);
      const n = audio.samples.length;
      const aTotal = n * 1024;
      aMovieDur = Math.round((aTotal / audio.sampleRate) * 1000);
      const aDurs = new Array(n).fill(1024);
      atrak = box(
        "trak",
        tkhd(2, aMovieDur, true, 0, 0),
        box(
          "mdia",
          mdhd(audio.sampleRate, aTotal),
          hdlr("soun", "SoundHandler"),
          box(
            "minf",
            full("smhd", 0, 0, u16(0), u16(0)),
            dinf(),
            box("stbl", full("stsd", 0, 0, u32(1), mp4a), stts(aDurs), stsc(n), stsz(audio.samples.map((s) => s.length)), stco(dataStart + vBytes))
          )
        )
      );
    }

    const movieDur = Math.max(vTotal, aMovieDur);
    const mvhd = full("mvhd", 0, 0, u32(0), u32(0), u32(1000), u32(movieDur), u32(0x00010000), u16(0x0100), zeros(10), MATRIX, zeros(24), u32(audio ? 3 : 2));
    const moov = atrak ? box("moov", mvhd, vtrak, atrak) : box("moov", mvhd, vtrak);
    const mdatHeader = cat([u32(8 + vBytes + aBytes), str("mdat")]);
    const parts = [ftyp, mdatHeader];
    for (const s of vs) parts.push(s.data);
    if (audio) for (const s of audio.samples) parts.push(s);
    parts.push(moov);
    return new Blob(parts, { type: "video/mp4" });
  }

  // --------------------------------------------------------- video paths

  async function findVideoConfig(hardwareAcceleration) {
    for (const codec of ["avc1.42E01F", "avc1.4D401F", "avc1.640028"]) {
      // VBR at a low target: a mostly static card table needs very few bits
      // per frame, and the encoder otherwise spends the spare budget
      // re-sharpening pixels that didn't change.
      for (const bitrateMode of ["variable", undefined]) {
        const cfg = { codec, width: RW, height: RH, bitrate: 450_000, framerate: 30, hardwareAcceleration, avc: { format: "avc" } };
        if (bitrateMode) cfg.bitrateMode = bitrateMode;
        try {
          const sup = await VideoEncoder.isConfigSupported(cfg);
          if (sup && sup.supported) return cfg;
        } catch (e) {
          /* try the next option */
        }
      }
    }
    return null;
  }

  // Encoder attempts, most reliable first. Some GPU (hardware) H.264
  // encoders reject canvas-backed frames mid-stream ("Unexpected frame
  // format") depending on the GPU/driver, so: Chrome's software encoder
  // first; then the hardware encoder fed plain RGBX pixels read back from a
  // CPU canvas (one fixed frame format, every frame); then hardware with
  // canvas frames. If all fail, the caller records in real time instead.
  async function encoderAttempts() {
    if (!window.VideoEncoder || !window.VideoFrame) return [];
    const out = [];
    const sw = await findVideoConfig("prefer-software");
    if (sw) out.push({ cfg: sw, pixels: false });
    const any = await findVideoConfig("no-preference");
    if (any) {
      out.push({ cfg: any, pixels: true });
      out.push({ cfg: any, pixels: false });
    }
    return out;
  }

  function makeStamp(job) {
    const d = new Date(job.createdAt || Date.now());
    const p = (n) => String(n).padStart(2, "0");
    return `HalGal.io · ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  async function makeVideo(job) {
    const canvas = $("replay-canvas");
    canvas.width = RW;
    canvas.height = RH;
    const ctx = canvas.getContext("2d");
    const assets = await loadAssets(job);
    checkCancel();
    // A fresh scene per attempt: each attempt re-streams the timeline.
    const scene = () => ({
      tl: new Timeline(job.players || []),
      names: job.players || [],
      verified: job.verified || [],
      expansion: !!job.expansion,
      assets,
      stamp: makeStamp(job),
    });
    const endT = (job.durationMs || 0) + HOLD_MS;
    const attempts = await encoderAttempts();
    for (let a = 0; a < attempts.length; a++) {
      try {
        return await encodeWithWebCodecs(job, scene(), canvas, attempts[a], endT);
      } catch (e) {
        if (e instanceof Cancelled) throw e;
        console.warn("[replay] encoder attempt failed, trying the next one", attempts[a], e);
        setProgress(0, t_("replayRetrying"));
      }
    }
    return recordRealtime(job, scene(), ctx, canvas, endT);
  }

  // Waits until the encoder's queue is down to max. Woken by the encoder's
  // own dequeue/output events (not throttled in hidden tabs); throws
  // EncoderStalled if it goes silent so the next encoder can be tried.
  async function waitForEncoder(enc, act, max) {
    const since = performance.now();
    while (enc.encodeQueueSize > max) {
      if (act.error) throw act.error;
      checkCancel();
      if (performance.now() - Math.max(act.last, since) > ENCODER_STALL_MS) throw new EncoderStalled("encoder stopped responding");
      await new Promise((r) => {
        act.wake = r;
        setTimeout(r, 25);
      });
    }
  }

  async function flushEncoder(enc, act) {
    let done = false;
    let err = null;
    enc.flush().then(
      () => (done = true),
      (e) => {
        err = e;
        done = true;
      },
    );
    const since = performance.now();
    while (!done) {
      checkCancel();
      if (performance.now() - Math.max(act.last, since) > ENCODER_STALL_MS) throw new EncoderStalled("encoder flush stalled");
      await new Promise((r) => {
        act.wake = r;
        setTimeout(r, 50);
      });
    }
    if (err) throw err;
  }

  async function encodeWithWebCodecs(job, S, view, attempt, endT) {
    const cfg = attempt.cfg;
    // Pixel mode draws on an offscreen CPU canvas and hands the encoder raw
    // RGBX bytes; the visible canvas just gets a preview copy now and then.
    let canvas = view;
    let ctx = view.getContext("2d");
    const viewCtx = ctx;
    if (attempt.pixels) {
      canvas = document.createElement("canvas");
      canvas.width = RW;
      canvas.height = RH;
      ctx = canvas.getContext("2d", { willReadFrequently: true });
    }
    const samples = [];
    let avcC = null;
    // Encoder liveness: last time it produced output or took a frame off its
    // queue, plus a waiter to wake when it does.
    const act = { error: null, last: performance.now(), wake: null };
    const poke = () => {
      act.last = performance.now();
      if (act.wake) {
        const w = act.wake;
        act.wake = null;
        w();
      }
    };
    const enc = new VideoEncoder({
      output: (chunk, meta) => {
        const b = new Uint8Array(chunk.byteLength);
        chunk.copyTo(b);
        samples.push({ data: b, ts: chunk.timestamp, key: chunk.type === "key" });
        if (!avcC && meta && meta.decoderConfig && meta.decoderConfig.description) avcC = toBytes(meta.decoderConfig.description);
        poke();
      },
      error: (e) => {
        act.error = e;
        poke();
      },
    });
    if (enc.addEventListener) enc.addEventListener("dequeue", poke);
    enc.configure(cfg);
    const bells = [];
    let t = 0;
    let lastDrawn = -1;
    let lastKey = -Infinity;
    let count = 0;
    let lastUi = 0;
    const label = t_("replayRendering");
    setProgress(0, label);

    try {
      // Fetch chunk 0, then always have the next chunk downloading while the
      // current one is being drawn and encoded.
      let pending = job.chunks > 0 ? fetchChunk(job.token, 0) : Promise.resolve([]);
      for (let c = 0; c < Math.max(1, job.chunks); c++) {
        const frames = await pending;
        checkCancel();
        pending = c + 1 < job.chunks ? fetchChunk(job.token, c + 1) : null;
        S.tl.append(frames);
        for (const f of frames) if (BELL_KINDS[f.k]) bells.push({ t: f.t, k: f.k });
        const final = c + 1 >= job.chunks;
        const limit = final ? endT : S.tl.lastT;
        // Now that more of the timeline is known, the next moment to draw
        // after the last drawn frame may be an event from this chunk.
        if (lastDrawn >= 0) t = nextTime(S.tl, lastDrawn, final ? endT : undefined);
        while (final ? t < endT : t <= limit) {
          if (act.error) throw act.error;
          drawScene(ctx, S, t);
          lastDrawn = t;
          const ts = Math.round(t * 1000);
          const vf = attempt.pixels
            ? new VideoFrame(ctx.getImageData(0, 0, RW, RH).data, { format: "RGBX", codedWidth: RW, codedHeight: RH, timestamp: ts })
            : new VideoFrame(canvas, { timestamp: ts });
          // Keyframes every 10s keep seeking usable without bloating the
          // file (each one re-sends the whole 720p picture).
          const key = t - lastKey >= 10000;
          if (key) lastKey = t;
          enc.encode(vf, { keyFrame: key });
          vf.close();
          count++;
          await waitForEncoder(enc, act, 6);
          const now = performance.now();
          if (count === 1 || now - lastUi > 200) {
            lastUi = now;
            if (attempt.pixels) viewCtx.drawImage(canvas, 0, 0);
            setProgress(0.88 * (t / endT), label);
            await yieldNow();
            checkCancel();
          }
          const nt = nextTime(S.tl, t, final ? endT : undefined);
          if (!final && nt > limit) break; // wait for the next chunk before deciding
          t = nt;
        }
      }
      await flushEncoder(enc, act);
    } finally {
      try {
        enc.close();
      } catch (e) {
        /* already closed */
      }
    }
    if (act.error) throw act.error;
    if (!avcC || samples.length === 0) throw new Error("no video");

    setProgress(0.9, t_("replayAudio"));
    const audio = await encodeAudio(bells, endT, (p) => setProgress(0.9 + 0.07 * p, t_("replayAudio")));
    if (!audio) toast(t_("replayNoAudio"));
    checkCancel();
    setProgress(0.98, t_("replayMuxing"));
    await sleep(0);
    const blob = mp4Mux({ samples, avcC, width: RW, height: RH, endMs: endT }, audio);
    return { blob, ext: "mp4" };
  }

  // Real-time fallback: plays the replay on the canvas while MediaRecorder
  // captures it (and the bell sounds) - takes as long as the game did.
  async function recordRealtime(job, S, ctx, canvas, endT) {
    if (!window.MediaRecorder || !canvas.captureStream) {
      const err = new Error(t_("replayUnsupported"));
      err.name = "ServerMessage";
      throw err;
    }
    for (let c = 0; c < job.chunks; c++) {
      S.tl.append(await fetchChunk(job.token, c));
      setProgress((0.08 * (c + 1)) / job.chunks, t_("replayPreparing"));
    }
    const types = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
    const mime = types.find((m) => MediaRecorder.isTypeSupported(m)) || "";
    const isMp4 = mime.startsWith("video/mp4");
    if (!isMp4) toast(t_("replayWebmFallback"));

    const stream = canvas.captureStream(30);
    let actx = null;
    let dest = null;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) {
      actx = new AC();
      dest = actx.createMediaStreamDestination();
      const track = dest.stream.getAudioTracks()[0];
      if (track) stream.addTrack(track);
    }
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 2_500_000 } : undefined);
    const parts = [];
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size) parts.push(e.data);
    };
    const stopped = new Promise((r) => (rec.onstop = r));

    drawScene(ctx, S, 0);
    rec.start(1000);
    const start = performance.now();
    if (actx) {
      if (actx.state === "suspended") await actx.resume().catch(() => {});
      const base = actx.currentTime + 0.05;
      for (const f of S.tl.frames) {
        const ch = CHIMES[f.k];
        if (!ch) continue;
        const at = base + f.t / 1000;
        for (const [mult, peak] of ch.partials) {
          const osc = actx.createOscillator();
          const gain = actx.createGain();
          osc.type = "sine";
          osc.frequency.value = ch.f * mult;
          gain.gain.setValueAtTime(0, at);
          gain.gain.linearRampToValueAtTime(peak, at + 0.005);
          gain.gain.exponentialRampToValueAtTime(0.001, at + ch.dur);
          osc.connect(gain).connect(dest);
          osc.start(at);
          osc.stop(at + ch.dur);
        }
      }
    }
    try {
      for (;;) {
        const t = performance.now() - start;
        if (t >= endT) break;
        checkCancel();
        drawScene(ctx, S, t);
        setProgress(0.08 + 0.9 * (t / endT), t_("replayRecording"));
        await sleep(33);
      }
      drawScene(ctx, S, endT);
      await sleep(120);
    } finally {
      if (rec.state !== "inactive") rec.stop();
      await stopped;
      stream.getTracks().forEach((tr) => tr.stop());
      if (actx) actx.close().catch(() => {});
    }
    checkCancel();
    const type = mime.split(";")[0] || "video/webm";
    return { blob: new Blob(parts, { type }), ext: isMp4 ? "mp4" : "webm" };
  }

  // t() from app.js, renamed locally because the render loops use t as time.
  function t_(key, ...args) {
    return t(key, ...args);
  }
})();
