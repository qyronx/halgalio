"use strict";

// ---- where the game server is ----
// The same static files are served by the Go server itself (same origin)
// and by a GitHub Pages copy. On GitHub Pages every API/websocket call goes
// to the Render server instead.
const GAME_SERVER = "halgalio.onrender.com";
const API_ORIGIN = location.hostname.endsWith("github.io") ? "https://" + GAME_SERVER : "";
const apiUrl = (path) => API_ORIGIN + path;
// Server-signed device id, so limits/bans can tell apart people who share
// one network (school, PC bang). Kept here because the server's cookie
// never reaches it from the GitHub Pages copy.
const DEVICE_KEY = "halgal_device";
function wsUrl() {
  const dev = storageGet(localStorage, DEVICE_KEY);
  const q = dev ? "?d=" + encodeURIComponent(dev) : "";
  if (API_ORIGIN) return "wss://" + GAME_SERVER + "/ws" + q;
  return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws${q}`;
}

// ---- tiny DOM helpers ----
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

// Discord check badge drawn after the name of a player who logged in with
// Discord. Guests can type the same name, so this badge (set by the server,
// see Player.Verified) is what tells the real account apart.
function verifiedBadge() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "verified-badge");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", t("verifiedTitle"));
  const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
  title.textContent = t("verifiedTitle");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#icon-verified");
  svg.appendChild(title);
  svg.appendChild(use);
  return svg;
}

// Appends "name [badge] (you)" to parent.
function appendName(parent, name, verified, isMe) {
  parent.appendChild(document.createTextNode(name));
  if (verified) parent.appendChild(verifiedBadge());
  if (isMe) parent.appendChild(document.createTextNode(t("youSuffix")));
}

// ---- synthesized bell sound (Web Audio API, no audio file needed) ----
let audioCtx = null;
function getAudioCtx() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!audioCtx) audioCtx = new AC();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  return audioCtx;
}
// Inharmonic partials (non-integer multiples of the fundamental) give the
// sine tones a metallic "bell" character instead of sounding like a flute.
function playChime(fundamental, duration, partials) {
  const ctx = getAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  for (const [mult, peak] of partials) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = fundamental * mult;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }
}
function playBellDing() {
  playChime(1300, 0.9, [
    [1, 0.3],
    [2.4, 0.12],
    [3.8, 0.06],
  ]);
}
function playBellThud() {
  playChime(260, 0.35, [
    [1, 0.25],
    [1.8, 0.08],
  ]);
}

// ---- i18n: browser language decides Korean vs English for the whole UI.
// navigator.language alone is only the FIRST entry of the browser's content-
// language list (chrome://settings/languages) - that list is separate from
// the browser's display/menu language, so checking the full navigator.
// languages list catches Korean wherever it appears in the user's prefs.
const LANG = (() => {
  const prefs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || "en"];
  return prefs.some((l) => l.toLowerCase().startsWith("ko")) ? "ko" : "en";
})();

const FRUIT_NAMES_KO = { strawberry: "딸기", lime: "라임", banana: "바나나", plum: "자두", grape: "포도", watermelon: "수박" };
function fruitName(fruit) {
  return LANG === "ko" ? FRUIT_NAMES_KO[fruit] || fruit : fruit;
}

const I18N = {
  en: {
    welcomeTitle: "Welcome to HalGal",
    welcomeSubtitle: "The classic fruit-slapping speed game (Halli Galli). Pick a nickname to jump in - no account needed.",
    nicknamePlaceholder: "Nickname",
    playButton: "Play",
    createRoomButton: "+ Create Room",
    quickMatchLabel: "Quick Match",
    roomCodePlaceholder: "Private room code",
    joinButton: "Join",
    cancelButton: "Cancel",
    publicRoomsHeading: "Public Rooms",
    liveGamesHeading: "Live Games",
    watchButton: "Watch",
    noLiveGames: "No live games to spectate right now.",
    noSearchResults: (q) => `No rooms match "${q}".`,
    roomSearchPlaceholder: "Search rooms by name...",
    spectatingBadge: "👁 Spectating",
    codeLabel: "Code:",
    copyButton: "Copy",
    qrButton: "QR",
    qrTitle: "Room QR code",
    qrHint: "Screenshot or download the QR code and share it with your friend. They can upload the image in the lobby to join instantly. Photos taken of the QR code may not scan properly.",
    qrDownload: "Download",
    qrShare: "Share",
    qrShareTitle: "HalGal room invite",
    qrShareText: "Join my HalGal room! Upload this QR image in the lobby to jump in.",
    qrShareFail: "Couldn't open the share sheet.",
    qrAlt: "QR code for your private room",
    qrCloseAria: "Close",
    qrUploadAria: "Join with a QR code image",
    qrReading: "Reading the QR code...",
    qrBadFile: "Please choose an image file.",
    qrTooBig: "That image is too large.",
    qrReadFail: "Couldn't open that image.",
    leaveButton: "Leave",
    startGameButton: "Start Game",
    leaveGameAria: "Leave game",
    kbdHints: "Space = Ring Bell   ·   Q = Flip Card",
    potBannerSuffix: "cards buried under the bell",
    flipCardButton: "Flip Card",
    ringBellAria: "Ring the bell",
    playAgainButton: "Play Again",
    leaveRoomButton: "Leave Room",
    createRoomTitle: "Create Room",
    roomNameLabel: "Room name",
    myRoomPlaceholder: "My Room",
    publicCheckboxLabel: "Public (listed for anyone to join)",
    playersLabel: "Players",
    createButton: "Create",
    botButton: "Bot",
    botModalTitle: "Bot Mode",
    botModalSubtitle: "Select difficulty",
    easy: "Easy",
    easyDesc: "Relaxed pace",
    normal: "Normal",
    normalDesc: "Balanced speed & accurate",
    hard: "Hard",
    hardDesc: "Lightning fast reaction time",
    startBotGame: "START",
    enterNicknamePrompt: "Please enter a nickname first.",
    okButton: "OK",

    roomEmpty: "No public rooms right now - create one!",
    hostPrefix: (name) => `host: ${name}`,
    publicLabel: "Public",
    privateLabel: "Private",
    randomMatchLabel: "Random Match",
    makePrivate: "Make Private",
    makePublic: "Make Public",
    captchaLabel: "Watch the moving dots and type the numbers you see",
    captchaPlaceholder: "Numbers",
    captchaLoading: "Loading…",
    captchaLoadFailed: "Couldn't load the picture. Tap ↻ for a new one.",
    captchaRefreshAria: "New picture",
    captchaTitle: "Make room public",
    captchaWhy: "A quick check so bots can't flood the public room list.",
    captchaEmpty: "Type the numbers you see moving.",
    captchaWrong: "Wrong - here's a new picture. Try again.",
    captchaExpired: "That picture expired - here's a new one.",
    captchaLimited: "Too many tries. Wait a little, then tap ↻.",
    waitTime: (m, s) => (m ? `${m} min ${s} s` : `${s} s`),
    publicRetry: (time) => `You're opening public rooms too fast. You can make another in ${time}.`,
    publicRetryReady: "You can make a public room again now.",
    youSuffix: " (you)",
    kickButton: "Kick",
    kickBlockButton: "Kick + Block",
    makeHostButton: "Make Host",
    hostHint: "You're the host. Start whenever everyone's ready.",
    guestHint: "Waiting for the host to start the game...",
    searching: (size) => `Searching for a ${size}-player match...`,
    searchingWithCount: (count, needed) => `Searching for a ${needed}-player match... (${count}/${needed} waiting)`,
    yourTurn: "Your turn to flip",
    theirTurn: (name) => `${name}'s turn to flip`,
    roundOver: "Round over",
    deckCount: (n) => `${n} in deck`,
    cardBackEmpty: "empty",
    gameOverWinner: (name) => `${name} wins!`,
    gameOverNoWinner: "Game over",
    scoreLine: (name, n) => `${name}: ${n} cards`,

    logStart: "The round has started!",
    logSkip: (name) => `${name} had no cards left to flip.`,
    logFlip: (name, n, fruit) => `${name} flipped ${n}× ${fruit}.`,
    logTimeoutFlip: (name, n, fruit) => `⏱ ${name} ran out of time - auto-flipped ${n}× ${fruit}.`,
    logLastChance: (name) => `⚠️ ${name} is out of cards - one last chance to win a pot before elimination.`,
    logEliminated: (name) => `💀 ${name} couldn't recover any cards and is out.`,
    logDisqualified: (name) => `🚫 ${name} was disqualified for 3 turn timeouts.`,
    logBellCorrect: (name, n) => `🔔 ${name} rang correctly and won ${n} card${n === 1 ? "" : "s"}!`,
    logBellWrongCard: (name, n, fruit) => `${name} rang incorrectly - their ${n}× ${fruit} got buried under the bell.`,
    logBellWrong: (name) => `${name} rang incorrectly.`,
    logBellLate: (name) => `${name} was just a moment too late.`,
    logGameOver: "The game has ended.",

    bellCorrect: (name, n) => `🔔 ${name} rang the bell - correct! Collected ${n} card${n === 1 ? "" : "s"}.`,
    bellWrong: (name) => `❌ ${name} rang the bell - wrong ring.`,
    disconnectedServer: "Disconnected from server.",
    removedByHost: "You were removed from the room by the host.",
    removedFromRoom: "You were removed from the room.",
    genericError: "Something went wrong.",
    codeCopied: "Room code copied.",

    chatToggleAria: "Toggle chat",
    closeAria: "Close chat",
    chatTitle: "Room Chat",
    chatPlaceholder: "Type a message...",
    chatSendButton: "Send",
    chatEmpty: "No messages yet - say hi!",
    chatYouSuffix: " (you)",

    logLeft: (name) => `🏳️ ${name} left the game.`,
    logStalemate: (name) => `🏁 Nobody has cards left to flip - game over. ${name} wins with the most cards!`,
    logStalemateTie: "🏁 Nobody has cards left to flip - game over. It's a tie!",
    leaveConfirmTitle: "Leave this game?",
    leaveConfirmText: "Your cards go under the bell and you're out of this round.",
    leaveConfirmSpectate: "Stop watching this game?",

    expansionTitle: "Expansion mode",
    expansionDesc: "+ Grape & watermelon · 84 cards · same-fruit sum of 4 also rings",
    expansionMini: "ring on 4 or 5",

    orDivider: "or",
    discordLoggedInAs: "Logged in with Discord",
    verifiedTitle: "Verified Discord account",
    logoutButton: "Logout",
    loginFailed: "Discord login didn't go through.",
    inviteReady: "Pick a nickname and you'll go straight into the invited room.",
    discordBannerAria: "Join the HalGalio Discord server",
    discordBannerTitle: "HalGalio Discord",
    discordBannerSub: "Find players · updates · events",
    discordBannerCta: "Join",

    replayOpenAria: "Watch / make a replay video",
    replayCopyAria: "Copy replay code",
    replayFileAria: "Download replay file",
    replayCodeCopied: "Replay code copied.",
    replayCopyFail: "Couldn't copy the replay code.",
    replayNotKept: "This game was too short to keep a replay.",
    replayInputHint: "Paste a replay code or attach a replay file. Replays expire 24 hours after the game.",
    replayAttach: "Attach file",
    replayLoad: "Load",
    replayNeedInput: "Paste a code or attach a replay file first.",
    replayFileTooBig: "That file is too large to be a replay.",
    replaySummary: (n, dur) => `A ${n}-player game · ${dur}`,
    replayImagesHint: "Optional: an image URL for each player (PNG, JPG or GIF) to show as their avatar.",
    replayImagePlaceholder: "Image URL (optional)",
    replayMakeVideo: "Make video",
    backButton: "Back",
    replayKeepOpen: "Keep this tab open until it finishes.",
    replayAnother: "Another replay",
    replayPreparing: "Preparing...",
    replayRendering: "Rendering video...",
    replayRetrying: "Retrying with another encoder...",
    replayRecording: "Recording video (real time)...",
    replayAudio: "Adding the bell sounds...",
    replayMuxing: "Putting the MP4 together...",
    replayDone: "Replay video ready!",
    replayNoAudio: "This browser can't encode sound - the video will be silent.",
    replayWebmFallback: "This browser can't make MP4 - saving as WebM instead.",
    replayUnsupported: "This browser can't record video. Try a recent Chrome, Edge or Safari.",
    replayFailed: "Couldn't make the replay video.",
    replayBadge: "REPLAY",
  },
  ko: {
    welcomeTitle: "HalGal에 오신 걸 환영해요",
    welcomeSubtitle: "추억의 카드 게임 할리갈리! 닉네임만 정하면 바로 대전할 수 있어요 - 계정 필요 없음.",
    nicknamePlaceholder: "닉네임",
    playButton: "시작하기",
    createRoomButton: "+ 방 만들기",
    quickMatchLabel: "빠른 매칭",
    roomCodePlaceholder: "비공개 방 코드",
    joinButton: "참가",
    cancelButton: "취소",
    publicRoomsHeading: "공개 방 목록",
    liveGamesHeading: "진행 중인 게임",
    watchButton: "관전하기",
    noLiveGames: "지금은 관전할 수 있는 게임이 없어요.",
    noSearchResults: (q) => `"${q}"와 일치하는 방이 없어요.`,
    roomSearchPlaceholder: "방 이름으로 검색...",
    spectatingBadge: "👁 관전 중",
    codeLabel: "코드:",
    copyButton: "복사",
    qrButton: "QR",
    qrTitle: "방 QR 코드",
    qrHint: "QR 코드를 스크린샷하거나 다운로드해 친구에게 공유해 주세요. 친구가 로비에서 이미지를 업로드하면 바로 입장할 수 있어요. 외부 촬영 사진은 인식이 어려울 수 있어요.",
    qrDownload: "다운로드",
    qrShare: "공유하기",
    qrShareTitle: "HalGal 방 초대",
    qrShareText: "HalGal 방에 놀러 와요! 로비에서 이 QR 이미지를 업로드하면 바로 입장할 수 있어요.",
    qrShareFail: "공유 창을 열 수 없어요.",
    qrAlt: "비공개 방 QR 코드",
    qrCloseAria: "닫기",
    qrUploadAria: "QR 코드 이미지로 입장",
    qrReading: "QR 코드를 읽는 중...",
    qrBadFile: "이미지 파일을 선택해주세요.",
    qrTooBig: "이미지가 너무 커요.",
    qrReadFail: "이미지를 열 수 없어요.",
    leaveButton: "나가기",
    startGameButton: "게임 시작",
    leaveGameAria: "게임 나가기",
    kbdHints: "스페이스 = 종 치기   ·   Q = 카드 뒤집기",
    potBannerSuffix: "장이 종 밑에 묻혀있어요",
    flipCardButton: "카드 뒤집기",
    ringBellAria: "종 치기",
    playAgainButton: "다시 하기",
    leaveRoomButton: "방 나가기",
    createRoomTitle: "방 만들기",
    roomNameLabel: "방 이름",
    myRoomPlaceholder: "내 방",
    publicCheckboxLabel: "공개 (누구나 목록에서 참가 가능)",
    playersLabel: "인원",
    createButton: "만들기",
    botButton: "Bot",
    botModalTitle: "봇전 모드",
    botModalSubtitle: "봇 난이도를 선택하세요",
    easy: "쉬움",
    easyDesc: "느긋한 속도",
    normal: "보통",
    normalDesc: "적절한 속도 & 정확함",
    hard: "어려움",
    hardDesc: "번개처럼 빠른 반응 속도",
    startBotGame: "START",
    enterNicknamePrompt: "먼저 닉네임을 입력해주세요.",
    okButton: "확인",

    roomEmpty: "지금은 공개 방이 없어요 - 방을 만들어보세요!",
    hostPrefix: (name) => `방장: ${name}`,
    publicLabel: "공개",
    privateLabel: "비공개",
    randomMatchLabel: "랜덤 매칭",
    makePrivate: "비공개로 전환",
    makePublic: "공개로 전환",
    captchaLabel: "점들이 움직이며 만드는 숫자를 입력하세요",
    captchaPlaceholder: "숫자 입력",
    captchaLoading: "불러오는 중…",
    captchaLoadFailed: "그림을 불러오지 못했어요. ↻ 를 눌러 새 그림을 받아주세요.",
    captchaRefreshAria: "새 그림",
    captchaTitle: "공개방으로 전환",
    captchaWhy: "봇이 공개방 목록을 도배하지 못하게 한 번만 확인할게요.",
    captchaEmpty: "움직이는 숫자를 입력해주세요.",
    captchaWrong: "틀렸어요. 새 그림으로 다시 입력해주세요.",
    captchaExpired: "시간이 지나 새 그림으로 바꿨어요.",
    captchaLimited: "시도가 너무 많아요. 잠시 후 ↻ 를 눌러주세요.",
    waitTime: (m, s) => (m ? `${m}분 ${s}초` : `${s}초`),
    publicRetry: (time) => `공개방을 너무 자주 만들었어요. ${time} 뒤에 다시 만들 수 있어요.`,
    publicRetryReady: "이제 다시 공개방을 만들 수 있어요.",
    youSuffix: " (나)",
    kickButton: "추방",
    kickBlockButton: "추방 + 차단",
    makeHostButton: "방장 위임",
    hostHint: "당신이 방장이에요. 준비되면 시작하세요.",
    guestHint: "방장이 게임을 시작하길 기다리는 중...",
    searching: (size) => `${size}인 매칭을 찾는 중...`,
    searchingWithCount: (count, needed) => `${needed}인 매칭을 찾는 중... (${count}/${needed}명 대기 중)`,
    yourTurn: "당신의 차례예요",
    theirTurn: (name) => `${name}님의 차례예요`,
    roundOver: "라운드 종료",
    deckCount: (n) => `덱에 ${n}장`,
    cardBackEmpty: "없음",
    gameOverWinner: (name) => `${name}님 승리!`,
    gameOverNoWinner: "게임 종료",
    scoreLine: (name, n) => `${name}: 카드 ${n}장`,

    logStart: "라운드가 시작됐어요!",
    logSkip: (name) => `${name}님은 뒤집을 카드가 없었어요.`,
    logFlip: (name, n, fruit) => `${name}님이 ${fruit} ${n}개를 뒤집었어요.`,
    logTimeoutFlip: (name, n, fruit) => `⏱ ${name}님이 시간 초과로 자동으로 ${fruit} ${n}개를 뒤집었어요.`,
    logLastChance: (name) => `⚠️ ${name}님은 카드가 없어요 - 탈락 전 마지막 기회예요.`,
    logEliminated: (name) => `💀 ${name}님은 카드를 회수하지 못해 탈락했어요.`,
    logDisqualified: (name) => `🚫 ${name}님은 시간 초과 3회로 실격됐어요.`,
    logBellCorrect: (name, n) => `🔔 ${name}님이 종을 정확히 쳐서 카드 ${n}장을 가져갔어요!`,
    logBellWrongCard: (name, n, fruit) => `${name}님이 종을 잘못 쳤어요 - ${fruit} ${n}개가 종 밑에 묻혔어요.`,
    logBellWrong: (name) => `${name}님이 종을 잘못 쳤어요.`,
    logBellLate: (name) => `${name}님이 아주 조금 늦었어요.`,
    logGameOver: "게임이 종료됐어요.",

    bellCorrect: (name, n) => `🔔 ${name}님이 종을 쳤어요 - 정답! 카드 ${n}장을 가져갔어요.`,
    bellWrong: (name) => `❌ ${name}님이 종을 쳤어요 - 오답이에요.`,
    disconnectedServer: "서버와 연결이 끊겼어요.",
    removedByHost: "방장에 의해 방에서 추방됐어요.",
    removedFromRoom: "방에서 제거됐어요.",
    genericError: "문제가 발생했어요.",
    codeCopied: "방 코드가 복사됐어요.",

    chatToggleAria: "채팅 열기/닫기",
    closeAria: "채팅 닫기",
    chatTitle: "대기방 채팅",
    chatPlaceholder: "메시지를 입력하세요...",
    chatSendButton: "전송",
    chatEmpty: "아직 메시지가 없어요 - 인사해보세요!",
    chatYouSuffix: " (나)",

    logLeft: (name) => `🏳️ ${name}님이 게임을 나갔어요.`,
    logStalemate: (name) => `🏁 더 이상 뒤집을 카드가 없어 게임이 끝났어요 - 카드가 가장 많은 ${name}님 승리!`,
    logStalemateTie: "🏁 더 이상 뒤집을 카드가 없어 게임이 끝났어요 - 무승부!",
    leaveConfirmTitle: "게임을 나갈까요?",
    leaveConfirmText: "나가면 카드가 종 밑에 묻히고 이번 판에서 탈락해요.",
    leaveConfirmSpectate: "관전을 그만둘까요?",

    expansionTitle: "확장판 모드",
    expansionDesc: "포도·수박 추가 · 카드 84장 · 같은 과일 합 4일 때도 종 치기",
    expansionMini: "합 4·5 종 치기",

    orDivider: "또는",
    discordLoggedInAs: "디스코드로 로그인됨",
    verifiedTitle: "디스코드 로그인 인증",
    logoutButton: "로그아웃",
    loginFailed: "디스코드 로그인에 실패했어요.",
    inviteReady: "닉네임을 정하면 초대받은 방으로 바로 들어가요.",
    discordBannerAria: "할가리오 디스코드 서버 참여하기",
    discordBannerTitle: "할가리오 디스코드 서버",
    discordBannerSub: "같이 할 사람 찾기 · 업데이트 · 이벤트",
    discordBannerCta: "참여",

    replayOpenAria: "리플레이 영상 보기/만들기",
    replayCopyAria: "리플레이 코드 복사",
    replayFileAria: "리플레이 파일 다운로드",
    replayCodeCopied: "리플레이 코드가 복사됐어요.",
    replayCopyFail: "리플레이 코드를 복사하지 못했어요.",
    replayNotKept: "너무 짧은 게임이라 리플레이가 저장되지 않았어요.",
    replayInputHint: "리플레이 코드를 붙여넣거나 리플레이 파일을 첨부하세요. 리플레이는 게임 후 24시간 동안만 유효해요.",
    replayAttach: "파일 첨부",
    replayLoad: "불러오기",
    replayNeedInput: "먼저 코드를 붙여넣거나 리플레이 파일을 첨부해주세요.",
    replayFileTooBig: "리플레이 파일이라기엔 너무 커요.",
    replaySummary: (n, dur) => `${n}명이 시작한 게임 · ${dur}`,
    replayImagesHint: "선택 사항: 플레이어별 이미지 URL(PNG, JPG, GIF)을 넣으면 프로필 사진으로 표시돼요.",
    replayImagePlaceholder: "이미지 URL (선택)",
    replayMakeVideo: "영상 만들기",
    backButton: "뒤로",
    replayKeepOpen: "완료될 때까지 이 탭을 열어 두세요.",
    replayAnother: "다른 리플레이",
    replayPreparing: "준비하는 중...",
    replayRendering: "영상 만드는 중...",
    replayRetrying: "다른 방식으로 다시 만드는 중...",
    replayRecording: "영상 녹화하는 중 (실시간)...",
    replayAudio: "종소리 넣는 중...",
    replayMuxing: "MP4로 합치는 중...",
    replayDone: "리플레이 영상이 완성됐어요!",
    replayNoAudio: "이 브라우저는 소리 인코딩을 지원하지 않아 무음 영상으로 만들어요.",
    replayWebmFallback: "이 브라우저는 MP4를 만들 수 없어 WebM으로 저장해요.",
    replayUnsupported: "이 브라우저는 영상 녹화를 지원하지 않아요. 최신 Chrome, Edge, Safari를 이용해주세요.",
    replayFailed: "리플레이 영상을 만들지 못했어요.",
    replayBadge: "리플레이",
  },
};
const t = (key, ...args) => {
  const v = I18N[LANG][key];
  return typeof v === "function" ? v(...args) : v;
};

// Server-originated error strings (from Go) aren't run through i18n on the
// backend - they're plain English. This maps the exact strings to Korean;
// anything not listed here (e.g. a future error the map hasn't caught up
// to yet) just falls back to the original English rather than breaking.
const SERVER_ERRORS_KO = {
  "can't change that right now": "지금은 변경할 수 없어요",
  "can't transfer host": "방장을 위임할 수 없어요",
  "unknown message type": "알 수 없는 요청이에요",
  "you're not in a room": "방에 참가하지 않은 상태예요",
  "room no longer exists": "더 이상 존재하지 않는 방이에요",
  "leave your current room first": "먼저 현재 방을 나가주세요",
  "room not found": "방을 찾을 수 없어요",
  "invalid match size": "잘못된 매칭 인원이에요",
  "already searching": "이미 매칭을 찾는 중이에요",
  "slow down": "너무 빨라요, 천천히 해주세요",
  "bad message": "잘못된 요청이에요",
  "game already in progress": "이미 게임이 진행 중이에요",
  "room is full": "방이 가득 찼어요",
  "you were removed from this room": "이 방에서 추방됐어요",
  "not your turn": "당신의 차례가 아니에요",
  "not in this room": "이 방에 있지 않아요",
  "random matches can't be replayed - start a new quick match": "랜덤 매칭은 다시 플레이할 수 없어요 - 새로 빠른 매칭을 시작해주세요",
  "no finished game to return from": "돌아갈 종료된 게임이 없어요",
  "only the host can start": "방장만 게임을 시작할 수 있어요",
  "game already started": "이미 게임이 시작됐어요",
  "not enough players": "인원이 부족해요",
  "only the host can kick": "방장만 추방할 수 있어요",
  "cannot kick during a game": "게임 중에는 추방할 수 없어요",
  "cannot kick yourself": "자기 자신은 추방할 수 없어요",
  "player not found": "플레이어를 찾을 수 없어요",
  "no private room code to share": "공유할 비공개 방 코드가 없어요",
  "couldn't make the QR code": "QR 코드를 만들지 못했어요",
  "invalid image": "이미지를 읽을 수 없어요 (PNG/JPG만 가능해요)",
  "image too large": "이미지가 너무 커요",
  "no QR code found in image": "이미지에서 QR 코드를 찾지 못했어요",
  "this QR code isn't a room code": "방 코드가 담긴 QR 코드가 아니에요",
  "server is busy, try again": "서버가 바빠요, 잠시 후 다시 시도해주세요",
  "couldn't read the image in time": "이미지를 읽는 데 너무 오래 걸렸어요",
  "couldn't read the image": "이미지를 읽지 못했어요",
  "this replay is damaged or invalid": "손상됐거나 올바르지 않은 리플레이예요",
  "this replay has expired": "만료된 리플레이예요 (24시간이 지났어요)",
  "this replay session has ended, open it again": "리플레이 세션이 끝났어요, 다시 불러와 주세요",
  "bad chunk": "잘못된 요청이에요",
  "you are opening public rooms too fast - try again soon": "공개방을 너무 자주 만들었어요. 잠시 뒤에 다시 시도해주세요",
  "you already have too many public rooms open": "이미 열어둔 공개방이 너무 많아요. 기존 방을 닫고 다시 시도해주세요",
  "too many public rooms are open from your network right now - try again later": "지금 같은 네트워크에서 열린 공개방이 너무 많아요. 잠시 후 다시 시도해주세요",
};
function translateServerError(msg) {
  if (LANG === "ko" && SERVER_ERRORS_KO[msg]) return SERVER_ERRORS_KO[msg];
  return msg;
}

// Translate every element marked up in index.html - runs once at load. The
// script tag is at the end of <body>, so the DOM is already parsed.
function applyStaticI18n() {
  document.documentElement.lang = LANG;
  document.querySelectorAll("[data-i18n]").forEach((node) => {
    const val = t(node.getAttribute("data-i18n"));
    if (typeof val === "string") node.textContent = val;
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((node) => {
    node.placeholder = t(node.getAttribute("data-i18n-placeholder"));
  });
  document.querySelectorAll("[data-i18n-aria]").forEach((node) => {
    node.setAttribute("aria-label", t(node.getAttribute("data-i18n-aria")));
  });
}
applyStaticI18n();

let ws = null;
let myId = null;
let pendingNickname = "";
let pendingBotDifficulty = null;
let myNickname = "";
let currentRoom = null; // last "sync" payload
// Spectators are never added to the room's Players list server-side, so we
// can tell locally: if myId isn't among currentRoom.players, we're watching
// read-only. Recomputed on every renderGame() call.
let amSpectating = false;
let lobbyTimer = null;
let toastTimer = null;

function showScreen(id) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  $(id).classList.add("active");
}

function toast(msg, variant) {
  const box = $("toast");
  box.textContent = msg;
  box.classList.remove("toast-success", "toast-error");
  box.classList.add(variant === "success" ? "toast-success" : "toast-error");
  box.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.add("hidden"), 3200);
}

function send(type, data) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(Object.assign({ type }, data || {})));
}

// ---- connection ----
function connect() {
  ws = new WebSocket(wsUrl());
  ws.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch (e) {
      return;
    }
    handleMessage(msg);
  };
  ws.onclose = () => {
    toast(t("disconnectedServer"));
    closeQrModal();
    setQrBusy(false);
    stopLobbyPolling();
    currentRoom = null;
    showScreen("screen-name");
  };
}

function handleMessage(msg) {
  switch (msg.type) {
    case "welcome":
      myId = msg.playerId;
      if (typeof msg.device === "string" && msg.device) storageSet(localStorage, DEVICE_KEY, msg.device);
      // Logged in with Discord: present the login token first, so the
      // server locks the nickname to the Discord username.
      if (discordToken) send("auth", { token: discordToken });
      send("set_nickname", { nickname: pendingNickname });
      break;
    case "nickname_ack":
      myNickname = msg.nickname;
      $("who").textContent = myNickname;
      if (pendingBotDifficulty) {
        const diff = pendingBotDifficulty;
        pendingBotDifficulty = null;
        send("create_bot_game", { difficulty: diff });
      } else {
        enterLobby();
        // Opened from an invite link: go straight into that room.
        const invite = storageGet(sessionStorage, INVITE_KEY);
        if (invite) {
          storageSet(sessionStorage, INVITE_KEY, null);
          send("join_room", { roomId: invite });
        }
      }
      break;
    case "room_list":
      lastJoinableRooms = msg.rooms || [];
      lastSpectatableRooms = msg.spectatable || [];
      applyRoomSearch();
      break;
    case "queued":
      showQueueBanner(msg.size);
      break;
    case "queue_update":
      updateQueueCount(msg.size, msg.count, msg.needed);
      break;
    case "queue_cancelled":
      hideQueueBanner();
      break;
    case "match_found":
      break;
    case "captcha":
      onCaptcha(msg);
      break;
    case "sync":
      onSyncCaptcha(msg);
      if (qrUploadBusy) {
        // Joined via QR: the "reading..." toast has done its job.
        setQrBusy(false);
        $("toast").classList.add("hidden");
      }
      onSync(msg);
      break;
    case "kicked":
      toast(msg.permanent ? t("removedByHost") : t("removedFromRoom"));
      backToLobbyLocal();
      break;
    case "left_room":
      backToLobbyLocal();
      break;
    case "chat":
      onChatMessage(msg);
      break;
    case "room_qr":
      qrShowPending = false;
      // Ignore a late answer if we've since left (or switched) the room.
      if (currentRoom && currentRoom.roomId === msg.roomId && typeof msg.png === "string") openQrModal(msg.png);
      break;
    case "qr_upload_ready":
      // Step 2 of 2: the server has granted exactly one binary frame.
      if (qrPendingBlob && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(qrPendingBlob);
        qrPendingBlob = null;
      }
      break;
    case "error":
      qrShowPending = false;
      if (qrUploadBusy) setQrBusy(false);
      setCaptchaBusy(false);
      if (msg.retryAfter > 0) {
        // Public-room rate limit: say exactly how long, and count it
        // down next to the captcha while it's on screen.
        toast(t("publicRetry", formatWait(msg.retryAfter)));
        if (captchaMode && !$("captcha-box").classList.contains("hidden")) startRetryCountdown(msg.retryAfter);
        break;
      }
      // While a captcha is on screen (e.g. the per-IP public-room cap
      // said no), keep the reason next to it, not just in a passing toast.
      if (captchaMode && !$("captcha-box").classList.contains("hidden") && msg.message) {
        setCaptchaError(translateServerError(msg.message));
      }
      toast(msg.message ? translateServerError(msg.message) : t("genericError"));
      break;
  }
}

function backToLobbyLocal() {
  closeQrModal();
  closeCaptchaModal();
  currentRoom = null;
  enterLobby();
}

function enterLobby() {
  hideQueueBanner();
  hideRoomChat();
  roomChatOpenFor = null;
  showScreen("screen-lobby");
  refreshRoomList();
  startLobbyPolling();
}

function startLobbyPolling() {
  stopLobbyPolling();
  lobbyTimer = setInterval(refreshRoomList, 4000);
}
function stopLobbyPolling() {
  if (lobbyTimer) clearInterval(lobbyTimer);
  lobbyTimer = null;
}
function refreshRoomList() {
  send("list_rooms");
}

function renderRoomRows(containerId, rooms, emptyText, buttonLabel, onAction) {
  const list = $(containerId);
  list.innerHTML = "";
  if (rooms.length === 0) {
    list.appendChild(el("div", "room-empty", emptyText));
    return;
  }
  for (const r of rooms) {
    const row = el("div", "room-row");
    const left = el("div");
    const name = el("span", "r-name", r.name);
    if (r.ext) name.appendChild(el("span", "badge ext-badge", "Ext."));
    const host = el("span", "r-host", r.host ? t("hostPrefix", r.host) : "");
    if (r.host && r.hostVerified) host.appendChild(verifiedBadge());
    left.appendChild(name);
    left.appendChild(host);
    const right = el("div");
    right.appendChild(el("span", "badge", `${r.count}/${r.max}`));
    const actionBtn = el("button", "btn small", buttonLabel);
    actionBtn.style.marginLeft = "10px";
    actionBtn.addEventListener("click", () => onAction(r.id));
    right.appendChild(actionBtn);
    row.appendChild(left);
    row.appendChild(right);
    list.appendChild(row);
  }
}

// Raw lists from the last "room_list" message - kept around so the search
// box can re-filter instantly client-side without a round-trip.
let lastJoinableRooms = [];
let lastSpectatableRooms = [];

function applyRoomSearch() {
  const q = $("input-room-search").value.trim().toLowerCase();
  const matches = (r) => !q || r.name.toLowerCase().includes(q);
  const emptyText = (fallback) => (q ? t("noSearchResults", $("input-room-search").value.trim()) : fallback);

  renderRoomRows(
    "room-list",
    lastJoinableRooms.filter(matches),
    emptyText(t("roomEmpty")),
    t("joinButton"),
    (id) => send("join_room", { roomId: id })
  );
  renderRoomRows(
    "spectate-list",
    lastSpectatableRooms.filter(matches),
    emptyText(t("noLiveGames")),
    t("watchButton"),
    (id) => send("spectate", { roomId: id })
  );
}
$("input-room-search").addEventListener("input", applyRoomSearch);

let activeQueueSize = null;

function showQueueBanner(size) {
  activeQueueSize = size;
  $("queue-text").textContent = t("searching", size);
  $("queue-banner").classList.remove("hidden");
}
function updateQueueCount(size, count, needed) {
  if (size !== activeQueueSize) return; // stale update from a cancelled queue
  $("queue-text").textContent = t("searchingWithCount", count, needed);
}
function hideQueueBanner() {
  activeQueueSize = null;
  $("queue-banner").classList.add("hidden");
}

// ---- sync dispatch ----
function onSync(msg) {
  currentRoom = msg;
  if (msg.state === "waiting") {
    stopLobbyPolling();
    showScreen("screen-room");
    renderRoom(msg);
  } else {
    stopLobbyPolling();
    closeQrModal();
    showScreen("screen-game");
    renderGame(msg);
    // Chat only ever applies to the friend-room waiting screen - hide it
    // the moment a round starts so it can't float on top of the game UI.
    hideRoomChat();
  }
}

// ---- room (waiting) screen ----
function renderRoom(r) {
  $("room-name").textContent = r.roomName;
  $("room-visibility").textContent = r.isRandom ? t("randomMatchLabel") : r.isPublic ? t("publicLabel") : t("privateLabel");

  const codeWrap = $("room-code-wrap");
  if (!r.isPublic && !r.isRandom) {
    codeWrap.classList.remove("hidden");
    $("room-code").textContent = r.roomId;
  } else {
    codeWrap.classList.add("hidden");
    closeQrModal(); // no private code any more (e.g. host made the room public)
  }

  const iAmHost = r.hostId === myId;

  // Expansion mode: friend rooms only. Everyone sees the switch's state;
  // only the host can flip it (the server enforces the same rule).
  $("room-ext-badge").classList.toggle("hidden", !r.expansion);
  const extRow = $("room-ext-row");
  const extSwitch = $("room-expansion");
  extRow.classList.toggle("hidden", !!(r.isRandom || r.isBot));
  extSwitch.checked = !!r.expansion;
  extSwitch.disabled = !iAmHost;
  extRow.classList.toggle("is-readonly", !iAmHost);

  const toggleBtn = $("btn-toggle-public");
  if (iAmHost && !r.isRandom) {
    toggleBtn.classList.remove("hidden");
    toggleBtn.textContent = r.isPublic ? t("makePrivate") : t("makePublic");
    toggleBtn.onclick = () => {
      // Going public may need a captcha: if so the server answers with
      // one instead of switching, and onCaptcha opens the modal.
      captchaMode = r.isPublic ? null : "toggle";
      send("set_public", { isPublic: !r.isPublic });
    };
  } else {
    toggleBtn.classList.add("hidden");
  }

  const list = $("player-list");
  list.innerHTML = "";
  for (const p of r.players) {
    const li = el("li");
    const nameWrap = el("div", "player-name");
    if (p.isHost) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", "#icon-crown");
      svg.appendChild(use);
      nameWrap.appendChild(svg);
    }
    appendName(nameWrap, p.nickname, p.verified, p.id === myId);
    li.appendChild(nameWrap);

    if (iAmHost && !r.isRandom && p.id !== myId) {
      const actions = el("div", "player-actions");
      const kickBtn = el("button", "btn tiny", t("kickButton"));
      kickBtn.addEventListener("click", () => send("kick", { targetId: p.id, permanent: false }));
      const banBtn = el("button", "btn tiny danger", t("kickBlockButton"));
      banBtn.addEventListener("click", () => send("kick", { targetId: p.id, permanent: true }));
      const hostBtn = el("button", "btn tiny", t("makeHostButton"));
      hostBtn.addEventListener("click", () => send("transfer_host", { targetId: p.id }));
      actions.appendChild(hostBtn);
      actions.appendChild(kickBtn);
      actions.appendChild(banBtn);
      li.appendChild(actions);
    }
    list.appendChild(li);
  }

  const startBtn = $("btn-start-game");
  if (iAmHost && !r.isRandom) {
    startBtn.classList.remove("hidden");
    startBtn.onclick = () => send("start_game");
  } else {
    startBtn.classList.add("hidden");
  }
  $("room-hint").textContent = iAmHost ? t("hostHint") : t("guestHint");

  toggleRoomChatVisibility(r);
}

// ---- room chat (friend-room waiting screen only) ----
// Reset whenever a fresh room is entered so messages from a previous room
// never bleed into a new one.
let roomChatLog = [];
let roomChatUnread = 0;
let roomChatOpenFor = null; // roomId the panel is currently showing, or null

function toggleRoomChatVisibility(r) {
  const fab = $("btn-room-chat-toggle");
  const panel = $("room-chat-panel");
  // Scoped deliberately narrow, matching the server: only non-random
  // ("friend") rooms while still in the waiting screen get chat. Random
  // matchmaking rooms skip straight to a game and have no lobby at all.
  const eligible = !r.isRandom;

  if (roomChatOpenFor !== r.roomId) {
    // Entered a different room than whatever chat state we had - reset.
    roomChatLog = [];
    roomChatUnread = 0;
    roomChatOpenFor = r.roomId;
    renderRoomChatLog();
    updateRoomChatUnreadBadge();
  }

  if (eligible) {
    fab.classList.remove("hidden");
  } else {
    fab.classList.add("hidden");
    panel.classList.add("hidden");
  }
}

function hideRoomChat() {
  $("btn-room-chat-toggle").classList.add("hidden");
  $("room-chat-panel").classList.add("hidden");
}

function renderRoomChatLog() {
  const log = $("room-chat-log");
  log.innerHTML = "";
  if (roomChatLog.length === 0) {
    log.appendChild(el("div", "room-chat-empty", t("chatEmpty")));
    return;
  }
  for (const m of roomChatLog) {
    const mine = m.playerId === myId;
    const wrap = el("div", "room-chat-msg" + (mine ? " rc-mine" : ""));
    if (!mine) {
      const who = el("div", "rc-name", m.nickname);
      if (m.verified) who.appendChild(verifiedBadge());
      wrap.appendChild(who);
    }
    const bubble = el("span", "rc-bubble", m.text);
    wrap.appendChild(bubble);
    log.appendChild(wrap);
  }
  log.scrollTop = log.scrollHeight;
}

function updateRoomChatUnreadBadge() {
  const badge = $("room-chat-unread");
  if (roomChatUnread > 0) {
    badge.textContent = roomChatUnread > 9 ? "9+" : String(roomChatUnread);
    badge.classList.remove("hidden");
  } else {
    badge.classList.add("hidden");
  }
}

function onChatMessage(msg) {
  // Only meaningful while looking at a friend room's waiting screen -
  // stray/late messages that arrive after leaving are ignored rather than
  // shown, so a delayed packet can't pop a message into the wrong room.
  if (!currentRoom || currentRoom.state !== "waiting" || currentRoom.isRandom) return;
  roomChatLog.push(msg);
  if (roomChatLog.length > 200) roomChatLog = roomChatLog.slice(-200);
  const panelOpen = !$("room-chat-panel").classList.contains("hidden");
  if (panelOpen) {
    renderRoomChatLog();
  } else if (msg.playerId !== myId) {
    roomChatUnread++;
    updateRoomChatUnreadBadge();
  }
}

$("btn-room-chat-toggle").addEventListener("click", () => {
  const panel = $("room-chat-panel");
  const opening = panel.classList.contains("hidden");
  panel.classList.toggle("hidden");
  if (opening) {
    roomChatUnread = 0;
    updateRoomChatUnreadBadge();
    renderRoomChatLog();
    $("input-room-chat").focus();
  }
});
$("btn-room-chat-close").addEventListener("click", () => {
  $("room-chat-panel").classList.add("hidden");
});

$("form-room-chat").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("input-room-chat");
  const text = input.value.trim();
  if (!text) return;
  send("chat", { text });
  input.value = "";
});

$("btn-copy-code").addEventListener("click", () => {
  const code = $("room-code").textContent;
  navigator.clipboard?.writeText(code).then(() => toast(t("codeCopied")));
});

// ---- private room QR: show (popup + download) and scan (image upload) ----
// Showing: the SERVER renders the QR for the room code and sends the PNG
// back over the websocket ("room_qr"); we only display/download it.
// Joining: pick an image (a photo, or a screenshot that merely contains the
// QR) next to the room-code field. The server does the actual decoding, so
// all we do here is make sure the file is a sane size/format first.
let qrPngBase64 = "";
let qrShowPending = false;
let qrShowTimer = null;
let qrPendingBlob = null;
let qrUploadBusy = false;
let qrBusyTimer = null;

const QR_MAX_BYTES = 1900 * 1024; // stay under the server's 2 MiB hard cap
const QR_MAX_SIDE = 2000; // longest side after the optional downscale
const QR_RAW_MAX_SIDE = 3000; // largest PNG/JPEG we'll send untouched
const QR_RAW_MAX_PIXELS = 5500000;
const QR_MAX_INPUT_BYTES = 25 * 1024 * 1024; // don't even try to decode bigger files

function openQrModal(b64) {
  qrPngBase64 = b64;
  const img = $("qr-image");
  img.alt = t("qrAlt");
  img.src = "data:image/png;base64," + b64;
  $("btn-qr-share").classList.toggle("hidden", !canShareQrFile());
  $("modal-qr").classList.remove("hidden");
  $("btn-qr-close").focus();
}

function closeQrModal() {
  const modal = $("modal-qr");
  if (modal.classList.contains("hidden") && !qrPngBase64) return;
  modal.classList.add("hidden");
  $("qr-image").removeAttribute("src");
  qrPngBase64 = "";
}

function b64ToBlob(b64, type) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

$("btn-show-qr").addEventListener("click", () => {
  if (qrShowPending) return;
  qrShowPending = true;
  clearTimeout(qrShowTimer);
  qrShowTimer = setTimeout(() => (qrShowPending = false), 5000);
  send("get_room_qr");
});

$("btn-qr-close").addEventListener("click", closeQrModal);
// Clicking the dimmed area outside the popup closes it; clicks that land on
// the popup itself (or its children) have a different target and don't.
$("modal-qr").addEventListener("click", (e) => {
  if (e.target === $("modal-qr")) closeQrModal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("modal-qr").classList.contains("hidden")) closeQrModal();
});

// ---- native share sheet (KakaoTalk, Discord, Instagram, Messages, ...) ----
// Web Share API level 2: hands the actual PNG file to the OS share sheet, so
// the receiving app gets the image itself, not a link. Only works in a secure
// context (https) and on browsers that support sharing files; where it isn't
// available the Share button is hidden and Download remains.
const QR_FILE_NAME = "halgal-room-qr.png";

function makeQrFile() {
  if (!qrPngBase64) return null;
  try {
    return new File([b64ToBlob(qrPngBase64, "image/png")], QR_FILE_NAME, { type: "image/png" });
  } catch (e) {
    return null; // very old browsers without the File constructor
  }
}

function canShareQrFile() {
  if (!navigator.share || !navigator.canShare) return false;
  try {
    const probe = new File([new Blob([""], { type: "image/png" })], QR_FILE_NAME, { type: "image/png" });
    return navigator.canShare({ files: [probe] });
  } catch (e) {
    return false;
  }
}

$("btn-qr-share").addEventListener("click", async () => {
  const file = makeQrFile();
  if (!file || !navigator.canShare || !navigator.canShare({ files: [file] })) {
    downloadQr(); // sharing not possible after all - fall back to saving
    return;
  }
  try {
    await navigator.share({ files: [file], title: t("qrShareTitle"), text: t("qrShareText") });
  } catch (e) {
    // AbortError = the user closed the share sheet; that's not an error.
    if (e && e.name !== "AbortError") toast(t("qrShareFail"));
  }
});

function downloadQr() {
  if (!qrPngBase64) return;
  // Blob URL rather than the data: URL - works with the page's CSP and is
  // the form every mobile browser accepts for a download.
  const url = URL.createObjectURL(b64ToBlob(qrPngBase64, "image/png"));
  const a = document.createElement("a");
  a.href = url;
  a.download = QR_FILE_NAME;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
$("btn-qr-download").addEventListener("click", downloadQr);

function setQrBusy(on) {
  qrUploadBusy = on;
  $("btn-join-qr").classList.toggle("is-busy", on);
  $("btn-join-qr").setAttribute("aria-busy", on ? "true" : "false");
  clearTimeout(qrBusyTimer);
  if (on) {
    // Safety net: whatever happens, never leave the button locked.
    qrBusyTimer = setTimeout(() => {
      qrUploadBusy = false;
      qrPendingBlob = null;
      $("btn-join-qr").classList.remove("is-busy");
      $("btn-join-qr").setAttribute("aria-busy", "false");
    }, 15000);
  } else {
    qrPendingBlob = null;
  }
}

async function loadBitmap(file) {
  if (window.createImageBitmap) {
    try {
      const b = await createImageBitmap(file);
      return { width: b.width, height: b.height, source: b, close: () => b.close() };
    } catch (e) {
      /* fall through to the <img> path (older Safari etc.) */
    }
  }
  const dataUrl = await new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result);
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(file);
  });
  const img = await new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error("decode"));
    i.src = dataUrl;
  });
  return { width: img.naturalWidth, height: img.naturalHeight, source: img, close: () => {} };
}

// Returns a PNG/JPEG Blob the server will accept, or null if it can't be made
// small enough. A reasonably sized PNG/JPEG goes up untouched (best fidelity
// for a small QR inside a big screenshot); anything else - WebP, HEIC, GIF,
// oversized photos - is redrawn on a canvas and re-encoded as JPEG.
async function prepareQrImage(file) {
  const bmp = await loadBitmap(file);
  try {
    const w = bmp.width;
    const h = bmp.height;
    if (!w || !h) throw new Error("empty image");
    const rawOk = file.type === "image/png" || file.type === "image/jpeg";
    if (rawOk && file.size <= QR_MAX_BYTES && Math.max(w, h) <= QR_RAW_MAX_SIDE && w * h <= QR_RAW_MAX_PIXELS) {
      return file;
    }
    const scale = Math.min(1, QR_MAX_SIDE / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * scale));
    const ch = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement("canvas");
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; // JPEG has no alpha: transparent areas become white
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(bmp.source, 0, 0, cw, ch);
    for (const q of [0.92, 0.85, 0.75, 0.6]) {
      const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", q));
      if (blob && blob.size <= QR_MAX_BYTES) return blob;
    }
    return null;
  } finally {
    bmp.close();
  }
}

async function startQrUpload(file) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  if ((file.type && !file.type.startsWith("image/")) || file.size === 0) {
    toast(t("qrBadFile"));
    return;
  }
  if (file.size > QR_MAX_INPUT_BYTES) {
    toast(t("qrTooBig"));
    return;
  }
  setQrBusy(true);
  toast(t("qrReading"), "success");
  let blob = null;
  try {
    blob = await prepareQrImage(file);
  } catch (e) {
    setQrBusy(false);
    toast(t("qrReadFail"));
    return;
  }
  if (!blob) {
    setQrBusy(false);
    toast(t("qrTooBig"));
    return;
  }
  qrPendingBlob = blob;
  // Step 1 of 2: tell the server how big the upload is. It answers with
  // "qr_upload_ready" (see handleMessage), and only then is the image sent.
  send("join_qr_begin", { size: blob.size });
}

$("btn-join-qr").title = t("qrUploadAria");
$("btn-join-qr").addEventListener("click", () => {
  if (qrUploadBusy) return;
  $("input-qr-file").click();
});
$("input-qr-file").addEventListener("change", (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = ""; // so picking the same file again still fires "change"
  if (file) startQrUpload(file);
});

$("room-expansion").addEventListener("change", (e) => {
  if (!currentRoom || currentRoom.hostId !== myId) {
    e.target.checked = !!(currentRoom && currentRoom.expansion);
    return;
  }
  send("set_expansion", { expansion: e.target.checked });
});

$("btn-leave-room").addEventListener("click", () => send("leave_room"));

// ---- leave game: white flag -> icon-only confirm (check = leave, X = stay) ----
function openLeaveConfirm() {
  $("leave-text").textContent = amSpectating ? t("leaveConfirmSpectate") : t("leaveConfirmText");
  $("modal-leave").classList.remove("hidden");
  $("btn-leave-cancel").focus();
}
function closeLeaveConfirm() {
  $("modal-leave").classList.add("hidden");
}
function isModalOpen() {
  return ["modal-leave", "modal-replay", "modal-create", "modal-bot", "modal-qr", "modal-captcha"].some((id) => !$(id).classList.contains("hidden"));
}
$("btn-leave-game").addEventListener("click", openLeaveConfirm);
$("btn-leave-cancel").addEventListener("click", closeLeaveConfirm);
$("btn-leave-confirm").addEventListener("click", () => {
  closeLeaveConfirm();
  send("leave_room");
});
$("modal-leave").addEventListener("click", (e) => {
  if (e.target === $("modal-leave")) closeLeaveConfirm();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("modal-leave").classList.contains("hidden")) closeLeaveConfirm();
});

// ---- game screen ----

function fruitIcon(fruit) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#fruit-" + fruit);
  svg.appendChild(use);
  return svg;
}

function buildCard(card) {
  const c = el("div", "card");
  const fruits = el("div", "card-fruits");
  const n = Math.max(1, Math.min(5, card.count));
  for (let i = 0; i < n; i++) fruits.appendChild(fruitIcon(card.fruit));
  c.appendChild(fruits);
  const count = el("div", "card-count", "×" + card.count);
  c.appendChild(count);
  return c;
}

let lastEventKey = "";
let turnTimerInterval = null;

function renderGame(r) {
  const g = r.game;
  if (!g) return;

  amSpectating = !(r.players || []).some((pl) => pl.id === myId);
  $("game-ext-badge").classList.toggle("hidden", !g.expansion);
  $("btn-bell").classList.toggle("hidden", amSpectating);
  $("spectator-badge").classList.toggle("hidden", !amSpectating);

  $("turn-indicator").textContent = g.over
    ? t("roundOver")
    : (() => {
        const cur = g.order.find((s) => s.id === g.turnPlayerId);
        if (!cur) return "";
        return cur.id === myId ? t("yourTurn") : t("theirTurn", cur.nickname);
      })();

  updateTurnTimer(g);
  updatePotBanner(g);

  const seats = $("seats");
  seats.innerHTML = "";
  for (const seat of g.order) {
    const div = el("div", "seat");
    if (seat.id === g.turnPlayerId && !g.over) div.classList.add("turn");
    if (seat.id === myId) div.classList.add("me");
    if (seat.eliminated) div.classList.add("eliminated");

    const header = el("div", "seat-header");
    const nameLine = el("div", "seat-name");
    appendName(nameLine, seat.nickname, seat.verified, seat.id === myId);
    if (seat.timeoutCount > 0 && !seat.eliminated) {
      nameLine.appendChild(el("span", "timeout-badge", `⏱ ${seat.timeoutCount}/3`));
    }
    header.appendChild(nameLine);
    header.appendChild(el("div", "deck-count", t("deckCount", seat.deckCount)));
    div.appendChild(header);

    const cardsWrap = el("div", "seat-cards");
    // Same two-tone wordmark as the top bar logo: "Hal" yellow, "Gal" red.
    const back = el("div", "card-back");
    if (seat.deckCount > 0) {
      back.appendChild(el("span", "brand-hal", "Hal"));
      back.appendChild(el("span", "brand-gal", "Gal"));
    } else {
      back.textContent = t("cardBackEmpty");
    }
    cardsWrap.appendChild(back);
    if (seat.topCard) {
      cardsWrap.appendChild(buildCard(seat.topCard));
    } else {
      cardsWrap.appendChild(el("div", "card-empty"));
    }
    div.appendChild(cardsWrap);
    seats.appendChild(div);
  }

  const flipBtn = $("btn-flip");
  const myTurn = !g.over && g.turnPlayerId === myId;
  flipBtn.classList.toggle("hidden", !myTurn);
  flipBtn.onclick = () => send("flip");

  handleEvent(g.event, r);

  if (g.over) {
    showGameOver(g, r);
  } else {
    $("gameover-overlay").classList.add("hidden");
  }
}

function updateTurnTimer(g) {
  clearInterval(turnTimerInterval);
  const timerEl = $("turn-timer");
  const textEl = $("turn-timer-text");
  if (g.over || !g.turnDeadline) {
    timerEl.classList.add("hidden");
    return;
  }
  timerEl.classList.remove("hidden");
  const tick = () => {
    const secsLeft = Math.max(0, Math.ceil((g.turnDeadline - Date.now()) / 1000));
    textEl.textContent = `${secsLeft}s`;
    timerEl.classList.toggle("low", secsLeft <= 5);
    if (secsLeft <= 0) clearInterval(turnTimerInterval);
  };
  tick();
  turnTimerInterval = setInterval(tick, 250);
}

function updatePotBanner(g) {
  const banner = $("pot-banner");
  if (!g.potCount) {
    banner.classList.add("hidden");
    return;
  }
  $("pot-count").textContent = g.potCount;
  banner.classList.remove("hidden");
}

// eventLine renders one game event as a log line. Shared with the replay
// video renderer (replay.js), which passes seat indexes as player ids.
function eventLine(event, nameOf) {
  const card = event.card;
  switch (event.kind) {
    case "start":
      return t("logStart");
    case "skip":
      return t("logSkip", nameOf(event.playerId));
    case "flip":
      return card ? t("logFlip", nameOf(event.playerId), card.count, fruitName(card.fruit)) : null;
    case "timeout_flip":
      return card ? t("logTimeoutFlip", nameOf(event.playerId), card.count, fruitName(card.fruit)) : null;
    case "last_chance":
      return t("logLastChance", nameOf(event.playerId));
    case "eliminated_no_cards":
      return t("logEliminated", nameOf(event.playerId));
    case "disqualified":
      return t("logDisqualified", nameOf(event.playerId));
    case "bell_correct":
      return t("logBellCorrect", nameOf(event.playerId), event.potSize || 0);
    case "bell_wrong":
      return card
        ? t("logBellWrongCard", nameOf(event.playerId), card.count, fruitName(card.fruit))
        : t("logBellWrong", nameOf(event.playerId));
    case "bell_late":
      return t("logBellLate", nameOf(event.playerId));
    case "game_over":
      return t("logGameOver");
    case "left":
      return t("logLeft", nameOf(event.playerId));
    case "stalemate": {
      // playerId is the winner: a player id live, a seat index in replays;
      // missing/""/-1 means a tie.
      const id = event.playerId;
      const hasWinner = id !== undefined && id !== null && id !== "" && id !== -1;
      return hasWinner ? t("logStalemate", nameOf(id)) : t("logStalemateTie");
    }
    default:
      return null;
  }
}

function syncNameOf(r) {
  return (id) => {
    const p = (r.players || []).find((pp) => pp.id === id);
    if (p) return p.nickname;
    // Players who left mid-round are gone from r.players but keep their seat.
    const seat = r.game && (r.game.order || []).find((s) => s.id === id);
    return seat && seat.nickname ? seat.nickname : "?";
  };
}

function handleEvent(event, r) {
  if (!event) return;
  const key = JSON.stringify(event) + r.roomId;
  if (key === lastEventKey) return; // avoid re-logging on duplicate syncs
  lastEventKey = key;

  const nameOf = syncNameOf(r);
  const line = eventLine(event, nameOf);
  if (!line) return;

  switch (event.kind) {
    case "start":
      // Every new round - bot game, friend-room start, or a fresh random
      // match - clears the previous round's log instead of letting it pile
      // up underneath the new game's events.
      $("event-log").innerHTML = "";
      break;
    case "bell_correct":
      toast(t("bellCorrect", nameOf(event.playerId), event.potSize), "success");
      playBellDing();
      flashBell(true);
      break;
    case "bell_wrong":
      toast(t("bellWrong", nameOf(event.playerId)), "error");
      playBellThud();
      flashBell(false);
      break;
  }
  const logEl = $("event-log");
  logEl.appendChild(el("div", null, line));
  while (logEl.children.length > 40) logEl.removeChild(logEl.firstChild);
  logEl.scrollTop = logEl.scrollHeight;
}

function flashBell(correct) {
  const btn = $("btn-bell");
  btn.classList.remove("flash-correct", "flash-wrong");
  // force reflow so the animation can restart
  void btn.offsetWidth;
  btn.classList.add(correct ? "flash-correct" : "flash-wrong");
}

function showGameOver(g, r) {
  const overlay = $("gameover-overlay");
  const nameOf = syncNameOf(r);
  closeLeaveConfirm();
  $("gameover-title").textContent = g.winnerId ? t("gameOverWinner", nameOf(g.winnerId)) : t("gameOverNoWinner");
  const scores = $("gameover-scores");
  scores.innerHTML = "";
  const sorted = [...g.order].sort((a, b) => b.deckCount + b.faceUpCount - (a.deckCount + a.faceUpCount));
  for (const s of sorted) {
    const line = t("scoreLine", s.nickname, s.deckCount + s.faceUpCount);
    const li = el("li");
    // Both languages start the line with the name, so the badge goes right after it.
    li.appendChild(document.createTextNode(s.nickname));
    if (s.verified) li.appendChild(verifiedBadge());
    li.appendChild(document.createTextNode(line.slice(s.nickname.length)));
    scores.appendChild(li);
  }
  // Random-match rooms are one-off pairings and can't be replayed; friend
  // rooms can go back to the lobby screen and start another round instead
  // of forcing everyone to leave (which used to delete the room).
  $("btn-play-again").classList.toggle("hidden", !!r.isRandom);
  setupReplayActions(g.replayId || "");
  overlay.classList.remove("hidden");
}

// ---- game over: replay code copy / replay file download ----
// The code is fetched as soon as the results show, so the copy button can
// write to the clipboard synchronously inside the click (Safari refuses
// clipboard writes that happen after an await).
let replayActionsFor = "";
let replayCodeCache = "";
function setupReplayActions(replayId) {
  const wrap = $("replay-actions");
  wrap.classList.toggle("hidden", !replayId);
  if (replayId === replayActionsFor) return;
  replayActionsFor = replayId;
  replayCodeCache = "";
  $("btn-replay-copy").classList.remove("is-done");
  $("btn-replay-file").classList.remove("is-done");
  if (!replayId) return;
  fetch(apiUrl("/api/replay/code?id=" + encodeURIComponent(replayId)), { cache: "no-store" })
    .then((res) => (res.ok ? res.text() : ""))
    .then((code) => {
      if (replayActionsFor === replayId) replayCodeCache = code;
    })
    .catch(() => {});
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) {
    /* fall through to the textarea fallback */
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (e) {
    ok = false;
  }
  ta.remove();
  return ok;
}

$("btn-replay-copy").addEventListener("click", async () => {
  const id = replayActionsFor;
  if (!id) return;
  let code = replayCodeCache;
  if (!code) {
    try {
      const res = await fetch(apiUrl("/api/replay/code?id=" + encodeURIComponent(id)), { cache: "no-store" });
      if (!res.ok) throw new Error("expired");
      code = await res.text();
      replayCodeCache = code;
    } catch (e) {
      toast(translateServerError("this replay has expired"));
      return;
    }
  }
  if (await copyText(code)) {
    $("btn-replay-copy").classList.add("is-done");
    toast(t("replayCodeCopied"), "success");
  } else {
    toast(t("replayCopyFail"));
  }
});

$("btn-replay-file").addEventListener("click", () => {
  const id = replayActionsFor;
  if (!id) return;
  // The server builds the file and names it with this device's local date
  // and time (it gets the UTC offset, since it can't know our timezone).
  const tzo = -new Date().getTimezoneOffset();
  const a = document.createElement("a");
  a.href = apiUrl(`/api/replay/file?id=${encodeURIComponent(id)}&tzo=${tzo}`);
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
  $("btn-replay-file").classList.add("is-done");
});

// ---- bell input ----
$("btn-bell").addEventListener("pointerdown", (e) => {
  if (!e.isTrusted) return;
  if (!currentRoom || currentRoom.state !== "playing") return;
  if (amSpectating) return; // read-only - also enforced server-side
  send("bell");
});
// Defense in depth: ignore any programmatic .click() call (untrusted) too.
$("btn-bell").addEventListener("click", (e) => {
  if (!e.isTrusted) e.stopImmediatePropagation();
});

// ---- PC keyboard shortcuts: Space rings the bell, Q flips ----
document.addEventListener("keydown", (e) => {
  if (!e.isTrusted) return; // same anti-macro rule as the bell button
  if (!currentRoom || currentRoom.state !== "playing") return;
  if (amSpectating) return; // read-only - also enforced server-side
  if (e.repeat) return; // ignore OS key-repeat from holding the key down
  if (isModalOpen()) return; // e.g. the leave confirm is up
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

  if (e.code === "Space") {
    e.preventDefault(); // stop the page from scrolling
    send("bell");
  } else if (e.code === "KeyQ") {
    if (!$("btn-flip").classList.contains("hidden")) {
      e.preventDefault();
      send("flip");
    }
  }
});

$("btn-back-to-lobby").addEventListener("click", () => {
  $("gameover-overlay").classList.add("hidden");
  send("leave_room");
});
$("btn-play-again").addEventListener("click", () => {
  $("gameover-overlay").classList.add("hidden");
  send("back_to_room");
});

// ---- forms / nav ----
$("form-name").addEventListener("submit", (e) => {
  e.preventDefault();
  // Logged in with Discord: the username is used (and enforced server-side).
  const raw = discordUsername || $("input-nickname").value.trim();
  if (!raw) return;
  pendingNickname = raw.slice(0, 32);
  connect();
});

// ---- public-room captcha ----
// Making a room public (creating it public, or switching a private room to
// public) needs the numbers from a server-drawn picture. The answer never
// reaches the page; each picture is good for one try, and a wrong answer
// comes back with a fresh picture. One #captcha-box is shared: it sits in
// the create form, or moves into #modal-captcha for the switch.
let captchaMode = null; // "create" | "toggle" | null
let captchaHasImage = false;

function captchaShow(slotId) {
  $(slotId).appendChild($("captcha-box"));
  $("captcha-box").classList.remove("hidden");
}
function captchaHide() {
  $("captcha-box").classList.add("hidden");
}
function setCaptchaError(text) {
  const el = $("captcha-error");
  el.textContent = text || "";
  el.classList.toggle("hidden", !text);
}

// "1분 23초" / "45초"
function formatWait(totalSecs) {
  const s = Math.max(0, Math.ceil(totalSecs));
  return t("waitTime", Math.floor(s / 60), s % 60);
}
// Live countdown under the captcha until another public room is allowed.
let retryTimer = null;
function stopRetryCountdown() {
  clearInterval(retryTimer);
  retryTimer = null;
}
function startRetryCountdown(secs) {
  stopRetryCountdown();
  const end = Date.now() + secs * 1000;
  const tick = () => {
    const left = Math.ceil((end - Date.now()) / 1000);
    if (left <= 0) {
      stopRetryCountdown();
      setCaptchaError(t("publicRetryReady"));
      return;
    }
    setCaptchaError(t("publicRetry", formatWait(left)));
  };
  tick();
  retryTimer = setInterval(tick, 500);
}
function setCaptchaStatus(text) {
  $("captcha-status").textContent = text;
  $("captcha-frame").classList.add("loading");
}
function requestCaptcha() {
  captchaHasImage = false;
  $("captcha-input").value = "";
  setCaptchaError("");
  setCaptchaStatus(t("captchaLoading"));
  send("get_captcha");
}
function setCaptchaBusy(busy) {
  $("btn-create-submit").disabled = busy;
  $("btn-captcha-submit").disabled = busy;
}
function captchaAnswer() {
  // Full-width digits (some IMEs) count too; the server normalizes the same way.
  return $("captcha-input").value
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/\D/g, "");
}
// Client-side check only for an empty box (no round trip for that).
function captchaReady() {
  if (captchaAnswer()) return true;
  setCaptchaError(t(captchaHasImage ? "captchaEmpty" : "captchaLoading"));
  $("captcha-input").focus();
  return false;
}
function captchaShake() {
  const box = $("captcha-box");
  box.classList.remove("shake");
  void box.offsetWidth; // restart the animation
  box.classList.add("shake");
}

function onCaptcha(msg) {
  setCaptchaBusy(false);
  const createOpen = captchaMode === "create" && !$("modal-create").classList.contains("hidden");
  if (!createOpen) {
    if (captchaMode !== "toggle" || !currentRoom) return; // stale answer
    if ($("modal-captcha").classList.contains("hidden")) openCaptchaModal();
  }

  $("captcha-input").value = "";
  if (msg.image) {
    // A plain <img> from the game server (not a data: URL), so the browser
    // shows it but won't let scripts read its pixels when the page lives
    // on another site.
    const img = $("captcha-image");
    img.onload = () => $("captcha-frame").classList.remove("loading");
    img.onerror = () => setCaptchaStatus(t("captchaLoadFailed"));
    img.dataset.answer = msg.answer || "";
    img.src = msg.image.startsWith("/") ? apiUrl(msg.image) : msg.image;
    captchaHasImage = true;
  } else {
    captchaHasImage = false;
    setCaptchaStatus(t("captchaLimited"));
  }

  const err = { wrong: "captchaWrong", expired: "captchaExpired", limited: "captchaLimited" }[msg.error];
  setCaptchaError(err ? t(err) : "");
  if (msg.error === "wrong" || msg.error === "expired") {
    captchaShake();
    // Keep the keyboard up for the retry (only after a real attempt - a
    // fresh form shouldn't pop the keyboard over the options).
    $("captcha-input").focus();
  }
}

// A sync means the room now exists / changed: close whatever captcha UI
// was waiting on it.
function onSyncCaptcha(msg) {
  stopRetryCountdown();
  setCaptchaBusy(false);
  if (captchaMode === "create") {
    $("modal-create").classList.add("hidden");
    captchaMode = null;
  }
  if (!$("modal-captcha").classList.contains("hidden") &&
      (msg.isPublic || msg.hostId !== myId || msg.state !== "waiting")) {
    closeCaptchaModal();
  }
}

function openCaptchaModal() {
  captchaShow("captcha-slot-modal");
  setCaptchaError("");
  $("modal-captcha").classList.remove("hidden");
}
function closeCaptchaModal() {
  stopRetryCountdown();
  if (captchaMode === "toggle") captchaMode = null;
  $("modal-captcha").classList.add("hidden");
  setCaptchaBusy(false);
}

$("btn-captcha-refresh").addEventListener("click", requestCaptcha);
$("captcha-input").addEventListener("input", () => {
  if (!retryTimer) setCaptchaError(""); // keep a running wait countdown visible
});
$("btn-captcha-cancel").addEventListener("click", closeCaptchaModal);
$("form-captcha").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!captchaReady()) return;
  setCaptchaBusy(true);
  send("set_public", { isPublic: true, captcha: captchaAnswer(), confirm: $("captcha-answer").value });
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("modal-captcha").classList.contains("hidden")) closeCaptchaModal();
});

function syncCreateCaptcha() {
  if ($("create-public").checked) {
    captchaShow("captcha-slot-create");
    if (!captchaHasImage) requestCaptcha();
  } else {
    captchaHide();
    setCaptchaError("");
  }
}

$("btn-create-room").addEventListener("click", () => {
  $("create-name").value = "";
  $("create-public").checked = true;
  $("create-max").value = "2";
  $("create-expansion").checked = false;
  captchaMode = "create";
  stopRetryCountdown();
  captchaHasImage = false; // always a fresh picture per opening
  setCaptchaBusy(false);
  $("modal-create").classList.remove("hidden");
  syncCreateCaptcha();
});
$("create-public").addEventListener("change", syncCreateCaptcha);
$("btn-cancel-create").addEventListener("click", () => {
  $("modal-create").classList.add("hidden");
  captchaMode = null;
  stopRetryCountdown();
});
$("form-create-room").addEventListener("submit", (e) => {
  e.preventDefault();
  const isPublic = $("create-public").checked;
  const data = {
    name: $("create-name").value.trim(),
    isPublic,
    maxPlayers: parseInt($("create-max").value, 10),
    expansion: $("create-expansion").checked,
  };
  if (isPublic) {
    // Stay open until the server answers: a sync (room made - closes this)
    // or a new captcha (wrong answer - shown right here).
    if (!captchaReady()) return;
    data.captcha = captchaAnswer();
    data.confirm = $("captcha-answer").value;
    setCaptchaBusy(true);
  } else {
    $("modal-create").classList.add("hidden");
    captchaMode = null;
  }
  send("create_room", data);
});

$("form-join-code").addEventListener("submit", (e) => {
  e.preventDefault();
  const code = $("input-room-code").value.trim();
  if (!code) return;
  send("join_room", { roomId: code });
  $("input-room-code").value = "";
});

$("btn-cancel-queue").addEventListener("click", () => send("cancel_queue"));

(function buildQuickMatchButtons() {
  const wrap = $("quickmatch-buttons");
  for (let size = 2; size <= 4; size++) {
    const b = el("button", "btn small", `${size}p`);
    b.addEventListener("click", () => send("quick_match", { size }));
    wrap.appendChild(b);
  }
})();

// ---- bot mode ----
$("btn-bot").addEventListener("click", () => {
  $("modal-bot").classList.remove("hidden");
});

$("btn-cancel-bot").addEventListener("click", () => $("modal-bot").classList.add("hidden"));

$("form-bot-setup").addEventListener("submit", (e) => {
  e.preventDefault();
  const selectedDiff = document.querySelector('input[name="bot-difficulty"]:checked')?.value || "NORMAL";
  $("modal-bot").classList.add("hidden");
  send("create_bot_game", { difficulty: selectedDiff });
});
// ---- Discord login ----
// The Discord round-trip always goes through the game server's single
// redirect URI; the server then sends the browser back to THIS page with a
// signed login token in the URL fragment (#login=...). The token is kept in
// localStorage and presented to /auth/me and the websocket - no cookies, so
// it works the same on the server's own page and on the GitHub Pages copy.
// Logged in -> the nickname box is locked to the Discord username. While the
// user stays logged in, a later visit whose token has expired is sent
// straight back through Discord login (auto-login); Logout turns that off.
let discordUsername = "";
let discordToken = "";
const AUTOLOGIN_KEY = "halgal_autologin";
const TOKEN_KEY = "halgal_discord_token";

function storageGet(store, key) {
  try {
    return store.getItem(key);
  } catch (e) {
    return null;
  }
}
function storageSet(store, key, val) {
  try {
    if (val === null) store.removeItem(key);
    else store.setItem(key, val);
  } catch (e) {
    /* private mode etc. */
  }
}

function applyDiscordState(username) {
  discordUsername = username || "";
  const input = $("input-nickname");
  $("btn-discord-login").classList.toggle("hidden", !!discordUsername);
  $("discord-user").classList.toggle("hidden", !discordUsername);
  if (discordUsername) {
    $("discord-username").textContent = discordUsername;
    input.value = discordUsername;
    input.readOnly = true;
    input.required = false;
  } else {
    if (input.readOnly) input.value = "";
    input.readOnly = false;
    input.required = true;
  }
}

function startDiscordLogin() {
  const back = location.origin + location.pathname;
  location.href = apiUrl("/auth/discord/login?return=" + encodeURIComponent(back));
}

async function initDiscordAuth() {
  // Coming back from Discord: #login=<token> or #login=failed.
  let loginResult = "";
  const m = /^#login=(.+)$/.exec(location.hash);
  if (m) {
    loginResult = m[1] === "failed" ? "failed" : "ok";
    if (loginResult === "ok") {
      storageSet(localStorage, TOKEN_KEY, decodeURIComponent(m[1]));
      storageSet(localStorage, AUTOLOGIN_KEY, "1");
    } else {
      storageSet(localStorage, AUTOLOGIN_KEY, null); // never loop on a failing login
      toast(t("loginFailed"));
    }
    history.replaceState(null, "", location.pathname + location.search);
  }

  const token = storageGet(localStorage, TOKEN_KEY) || "";
  let me = null;
  try {
    const res = await fetch(apiUrl("/auth/me"), {
      cache: "no-store",
      headers: token ? { Authorization: "Bearer " + token } : {},
    });
    if (res.ok) me = await res.json();
  } catch (e) {
    me = null;
  }
  if (!me || !me.enabled) return; // login not configured (or server unreachable)
  $("discord-auth").classList.remove("hidden");

  if (me.loggedIn && me.username) {
    discordToken = token;
    storageSet(localStorage, AUTOLOGIN_KEY, "1");
    applyDiscordState(me.username);
    return;
  }
  discordToken = "";
  if (token) storageSet(localStorage, TOKEN_KEY, null); // expired/invalid
  applyDiscordState("");
  // Auto-login: logged in before and never logged out -> go through Discord
  // again. Once per tab session, so a cancelled/denied login can't loop.
  if (storageGet(localStorage, AUTOLOGIN_KEY) === "1" && !storageGet(sessionStorage, AUTOLOGIN_KEY) && !loginResult) {
    storageSet(sessionStorage, AUTOLOGIN_KEY, "1");
    startDiscordLogin();
  }
}

$("btn-discord-login").addEventListener("click", (e) => {
  e.preventDefault();
  startDiscordLogin();
});

$("btn-discord-logout").addEventListener("click", () => {
  storageSet(localStorage, AUTOLOGIN_KEY, null);
  storageSet(localStorage, TOKEN_KEY, null);
  discordToken = "";
  applyDiscordState("");
  $("input-nickname").focus();
});

// Invite links (?join=<room code>, e.g. posted by the Discord bot): the code
// is kept for this tab - it survives the Discord auto-login round trip - and
// used right after the nickname is set.
const INVITE_KEY = "halgal_invite";
(function readInviteLink() {
  const q = new URLSearchParams(location.search);
  const code = (q.get("join") || "").trim();
  if (!q.has("join")) return;
  q.delete("join");
  const rest = q.toString();
  history.replaceState(null, "", location.pathname + (rest ? "?" + rest : "") + location.hash);
  if (!/^[0-9a-f]{32}$/i.test(code)) return;
  storageSet(sessionStorage, INVITE_KEY, code.toLowerCase());
  toast(t("inviteReady"), "success");
})();

initDiscordAuth();
