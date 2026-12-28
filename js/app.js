(() => {
  "use strict";

  const MIN_WORDS = 5;
  const MAX_WORDS = 200;
  const MAX_EXTRA = 30;
  const FONT_GATE_TIMEOUT_MS = 200;
  const FONT_WIDTH_DELTA_THRESHOLD = 0.05;
  const RESIZE_DEBOUNCE_MS = 100;
  // Follower caret: redaman kritis, jadi caret tidak berhenti lalu melompat ulang tiap ketukan.
  // Spring redaman kritis menjaga velocity antar ketukan; tween me-restart
  // easing tiap ketukan sehingga lag menumpuk saat mengetik cepat (terukur
  // median 35,66px pada 50ms/ketuk, 83,03px pada 30ms, 186,70px pada 16ms).
  // Omega 115: simulasi lag median 7,8px pada 30ms/ketuk dan 9,7px pada
  // 16ms/ketuk, tanpa overshoot karena redaman kritis.
  const CARET_SPRING_OMEGA = 115;
  const CARET_MAX_SPEED = 3000;
  const CARET_SETTLE_DISTANCE = 0.05;
  const CARET_SETTLE_SPEED = 2;
  const CARET_MAX_FRAME_DT = 0.05;
  const CARET_BLINK_IDLE_MS = 1000;
  const CARET_TWEEN_DURATIONS = { tween85: 85, tween100: 100, tween150: 150 };
  const LINE_SCROLL_DURATION_MS = 0; // instan seperti default Monkeytype (smoothLineScroll off)
  const WINDOW_LINES_BEFORE = 1;
  const WINDOW_LINES_AFTER = 3;
  const STORAGE_COLLECTION_KEY = "typetranslate.collection";
  const STORAGE_MEMORIZED_KEY = "typetranslate.memorized";
  const LEVEL_LABELS = { 1: "Dasar", 2: "Menengah", 3: "Akademik" };
  const reducedMotionQuery = typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;

  const el = id => document.getElementById(id);
  const wrapperEl = el("words-wrapper");
  const wordsStageEl = el("words-stage");
  const wordsEl = el("words");
  const caretEl = el("caret");
  const inputEl = el("hidden-input");
  const statTimeEl = el("stat-time");
  const statProgressEl = el("stat-progress");
  const statWpmEl = el("stat-wpm");
  const statAccEl = el("stat-acc");
  const mobileSettingsBtnEl = el("btn-mobile-settings");
  const mobileSettingsSummaryMainEl = el("mobile-settings-summary-main");
  const mobileSettingsSummarySubEl = el("mobile-settings-summary-sub");
  const mobileSettingsBackdropEl = el("mobile-settings-backdrop");
  const mobileSettingsSheetEl = el("mobile-settings-sheet");
  const mobileSettingsControlsEl = el("mobile-settings-controls");
  const closeMobileSettingsBtnEl = el("btn-close-mobile-settings");
  const mobileMultiplayerBtnEl = el("btn-mobile-multiplayer");
  const settingsControlsHomeEl = el("settings-controls-home");
  const settingsControlsEl = el("settings-controls");
  const mobileRepeatBtnEl = el("btn-mobile-repeat");
  const mobileNewBtnEl = el("btn-mobile-new");
  const promptLabelEl = el("prompt-label");
  const poolNoticeEl = el("pool-notice");
  const hintSynEl = el("hint-synonym");
  const gameEl = el("game");
  const resultEl = el("result");
  const resTimeEl = el("res-time");
  const resWpmEl = el("res-wpm");
  const resAccEl = el("res-acc");
  const resCorrectEl = el("res-correct");
  const missedEl = el("missed");
  const retryMissedBtnEl = el("btn-retry-missed");
  const bookBtnEl = el("btn-book");
  const practiceModeBtnEl = el("btn-practice-mode");
  const practiceModePopoverEl = el("practice-mode-popover");
  const levelModesEl = el("level-modes");
  const countInputEl = el("word-count-input");
  const bookTriggerCountEl = el("book-trigger-count");
  const collectionBackdropEl = el("collection-backdrop");
  const collectionPanelEl = el("collection-panel");
  const closeBookBtnEl = el("btn-close-book");
  const collectionTotalEl = el("collection-total");
  const collectionMemorizedEl = el("collection-memorized");
  const collectionPercentEl = el("collection-percent");
  const collectionProgressEl = el("collection-progress");
  const collectionProgressFillEl = el("collection-progress-fill");
  const practiceUnmemorizedBtnEl = el("btn-practice-unmemorized");
  const collectionUnmemorizedNoteEl = el("collection-unmemorized-note");
  const collectionFilterEl = el("collection-level-filter");
  const collectionStatusFilterEl = el("collection-status-filter");
  const collectionSearchEl = el("collection-search");
  const collectionListHeadEl = el("collection-list-head");
  const collectionEmptyEl = el("collection-empty");
  const collectionListEl = el("collection-list");

  let allWords = [];
  let vocabById = new Map();
  let enToIds = new Map();
  let words = [];
  let total = 25;
  let direction = "id-en";
  let practiceModeOpen = false;
  let mode = "dengan";
  let wordSource = "bank";
  let sessionSource = "bank";
  let sessionIsRetryMissed = false;
  let sessionCountPartial = false;
  let level = 1;
  let collectionIds = [];
  let collectionSet = new Set();
  let memorizedSet = new Set();
  let collectionDirty = false;
  let collectionFilter = "all";
  let collectionStatusFilter = "all";
  let collectionSearchQuery = "";
  let bookOpen = false;
  let mobileSettingsOpen = false;
  let keyboardOpen = false;
  let keyboardBaselineHeight = 0;
  let keyboardBlurTimerId = null;
  let queue = [];
  let tokens = [];
  let typedHistory = [];
  let committedResults = [];
  let wordEls = [];
  let wordMeta = [];
  let lineEls = [];
  let lineGroups = [];
  let mountedLineEls = new Map();
  let windowStartLine = 0;
  let windowEndLine = -1;
  let lineTops = [];
  let wordLineIdx = [];
  let layoutContainerWidth = 0;
  let layoutLineStepPx = 65;
  let tIdx = 0;
  let typed = "";
  let wordFailed = [];
  let startedAt = null;
  let timerId = null;
  let blinkTimerId = null;
  let blinkDeadlineAt = 0;
  let resizeTimerId = null;
  let initialStartDone = false;
  let isBlinking = false;
  let correctWords = 0;
  let correctChars = 0;
  let totalChars = 0;
  // Akurasi per ketukan: kesalahan yang dikoreksi tetap tercatat,
  // seperti mesin ketik umumnya. Koleksi/skor kata tetap final-state.
  let keyCorrect = 0;
  let keyTotal = 0;
  let missed = [];
  let finished = false;
  let raceState = null;
  let lobbyLocked = false;
  let raceCompletedWords = 0;
  let tabPressed = false;
  let activeLine = -1;
  let currentScrollY = -1;
  let lastWrittenCaretX = NaN;
  let lastWrittenCaretY = NaN;
  let lastWrittenScrollY = NaN;
  let scrollVisualY = 0;
  let scrollTargetY = 0;
  let scrollAnimFromY = 0;
  let scrollAnimStartTs = 0;
  let scrollAnimActive = false;
  let pendingLineSnap = false;
  let lastCaretX = 0;
  let lastCaretY = 0;
  let caretWidth = 2;
  let caretHeight = 28.8;
  let cachedChWidth = 14.4;
  let fontRelayoutCount = 0;
  let cachedLetterTop = 18;
  let cachedLetterHeight = 30;
  let caretVisible = false;

  let caretAnimRaf = null;
  let caretAnimLastTs = 0;
  let caretAnimX = 0;
  let caretAnimY = 0;
  let caretAnimVX = 0;
  let caretAnimVY = 0;
  let caretTargetX = 0;
  let caretTargetY = 0;
  let caretAnimReady = false;
  let caretMode = "tween100";
  let caretTweenFromX = 0;
  let caretTweenFromY = 0;
  let caretTweenStartTs = 0;
  let caretTweenDurationMs = 100;
  let composingInput = false;
  let compositionSuppressed = false;
  let replacementCommittedText = "";
  let replacementCommittedAt = 0;
  let compositionBaseTyped = "";
  let compositionText = "";
  let compositionCommittedText = "";
  let compositionCommittedAt = 0;
  let typingRenderRaf = null;
  let deferTypingFlush = false;
  const pendingTypingWords = new Set();

  let lastTimeText = "";

  try {
    const caretParam = new URLSearchParams(window.location.search || "").get("caret");
    if (
      caretParam === "spring" ||
      Object.prototype.hasOwnProperty.call(CARET_TWEEN_DURATIONS, caretParam)
    ) {
      caretMode = caretParam;
      caretTweenDurationMs = CARET_TWEEN_DURATIONS[caretParam] || 100;
    }
  } catch (_) {}


  const mobileLayoutQuery = typeof window.matchMedia === "function"
    ? window.matchMedia("(max-width: 640px)")
    : null;

  function isMobileLayout() {
    return Boolean(mobileLayoutQuery && mobileLayoutQuery.matches);
  }

  function updateMobileSummary() {
    const modeLabel = mode === "tanpa" ? "Tanpa Terjemahan" : "Dengan Terjemahan";
    const sourceLabel = wordSource === "unmemorized" ? "Belum Hafal" : LEVEL_LABELS[level];
    const directionLabel = direction === "en-id" ? "Ke Indonesia" : "Ke Inggris";
    if (mobileSettingsSummaryMainEl) {
      mobileSettingsSummaryMainEl.textContent = `${modeLabel} · ${sourceLabel}`;
    }
    if (mobileSettingsSummarySubEl) {
      mobileSettingsSummarySubEl.textContent = `${directionLabel} · ${total} kata`;
    }
  }

  function updateProgress() {
    if (!statProgressEl) return;
    const completed = finished
      ? queue.length
      : Math.min(queue.length, tokens[tIdx] ? tokens[tIdx].wordIdx : queue.length);
    statProgressEl.textContent = `${completed}/${queue.length || total} kata`;
  }

  function focusTypingInput() {
    if (mobileSettingsOpen || bookOpen || practiceModeOpen) return;
    if (inputEl && typeof inputEl.focus === "function") {
      inputEl.focus({ preventScroll: true });
    }
  }

  function placeSettingsControls() {
    if (!settingsControlsEl) return;
    const target = isMobileLayout() ? mobileSettingsControlsEl : settingsControlsHomeEl;
    if (target && settingsControlsEl.parentNode !== target) {
      target.appendChild(settingsControlsEl);
    }
    if (!isMobileLayout() && mobileSettingsOpen) closeMobileSettings({ restoreFocus: false });
  }

  function openMobileSettings() {
    if (!isMobileLayout() || lobbyLocked || raceState) return;
    closePracticeModePopover();
    placeSettingsControls();
    mobileSettingsOpen = true;
    if (mobileSettingsBackdropEl) mobileSettingsBackdropEl.hidden = false;
    if (mobileSettingsSheetEl) mobileSettingsSheetEl.hidden = false;
    if (mobileSettingsBtnEl) mobileSettingsBtnEl.setAttribute("aria-expanded", "true");
    document.body.classList.add("mobile-settings-open");
    if (inputEl && typeof inputEl.blur === "function") inputEl.blur();
    setKeyboardOpen(false);
    if (closeMobileSettingsBtnEl && typeof closeMobileSettingsBtnEl.focus === "function") {
      closeMobileSettingsBtnEl.focus({ preventScroll: true });
    }
  }

  function closeMobileSettings({ restoreFocus = true } = {}) {
    if (!mobileSettingsOpen) return;
    mobileSettingsOpen = false;
    closePracticeModePopover();
    if (mobileSettingsBackdropEl) mobileSettingsBackdropEl.hidden = true;
    if (mobileSettingsSheetEl) mobileSettingsSheetEl.hidden = true;
    if (mobileSettingsBtnEl) mobileSettingsBtnEl.setAttribute("aria-expanded", "false");
    document.body.classList.remove("mobile-settings-open");
    updateMobileSummary();
    if (restoreFocus && mobileSettingsBtnEl && typeof mobileSettingsBtnEl.focus === "function") {
      mobileSettingsBtnEl.focus({ preventScroll: true });
    }
  }

  function setKeyboardOpen(next) {
    const value = Boolean(next && isMobileLayout());
    if (value === keyboardOpen) return;
    keyboardOpen = value;
    document.body.classList.toggle("keyboard-open", keyboardOpen);
    // Header menyusut dengan transisi; anchor input dihitung ulang setelahnya
    // agar tidak mengejar layout di tengah animasi.
    setTimeout(() => positionHiddenInput(true), 190);
  }

  function updateViewportState() {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    const visualHeight = vv && Number(vv.height) > 0
      ? Number(vv.height)
      : Number(window.innerHeight) || 0;
    if (visualHeight > 0 && document.body && document.body.style) {
      if (typeof document.body.style.setProperty === "function") {
        document.body.style.setProperty("--visual-height", `${Math.round(visualHeight)}px`);
      } else {
        document.body.style["--visual-height"] = `${Math.round(visualHeight)}px`;
      }
    }
    if (!isMobileLayout()) {
      keyboardBaselineHeight = visualHeight;
      setKeyboardOpen(false);
      return;
    }
    const inputFocused = document.activeElement === inputEl;
    if (!inputFocused && visualHeight > keyboardBaselineHeight) {
      keyboardBaselineHeight = visualHeight;
    }
    const layoutHeight = Number(window.innerHeight) || keyboardBaselineHeight || visualHeight;
    const shrunkBy = Math.max(
      keyboardBaselineHeight - visualHeight,
      layoutHeight - visualHeight
    );
    setKeyboardOpen(inputFocused && shrunkBy > 120);
  }

  function positionHiddenInput(force = false) {
    if (!inputEl || !wrapperEl || !isMobileLayout()) return;
    // Offset chain, bukan getBoundingClientRect: jalur ketik tetap 0 rect.
    let left = 0;
    let top = 0;
    let node = wrapperEl;
    while (node) {
      left += Number(node.offsetLeft) || 0;
      top += Number(node.offsetTop) || 0;
      node = node.offsetParent || null;
    }
    const scrollX = Number(window.scrollX) || 0;
    const scrollY = Number(window.scrollY) || 0;
    const vv = window.visualViewport;
    const vvLeft = vv ? Number(vv.offsetLeft) || 0 : 0;
    const vvTop = vv ? Number(vv.offsetTop) || 0 : 0;
    const nextLeft = Math.max(0, Math.round(left - scrollX - vvLeft + caretTargetX));
    const nextTop = Math.max(0, Math.round(
      top - scrollY - vvTop + caretTargetY - scrollVisualY
    ));
    if (force || inputEl.style.left !== `${nextLeft}px`) {
      inputEl.style.left = `${nextLeft}px`;
    }
    if (force || inputEl.style.top !== `${nextTop}px`) {
      inputEl.style.top = `${nextTop}px`;
    }
    inputEl.style.bottom = "auto";
  }

  function shuffle(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function seededShuffle(arr, seed) {
    const copy = [...arr];
    let state = (Number(seed) >>> 0) || 0x9e3779b9;
    const random = () => {
      state += 0x6d2b79f5;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function fmtTime(ms) {
    const secs = Math.max(0, Math.floor(ms / 1000));
    const mins = Math.floor(secs / 60);
    return `${mins}:${String(secs % 60).padStart(2, "0")}`;
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getIndonesianAnswers(word) {
    const primaryEn = word.en[0] || "";
    const bankMatches = enToIds.get(primaryEn) || [];
    const answers = [word.id];
    for (const alt of word.idAlt || []) {
      if (!answers.includes(alt)) {
        answers.push(alt);
      }
    }
    for (const match of bankMatches) {
      if (match.pos !== word.pos) continue;
      if (!answers.includes(match.id)) {
        answers.push(match.id);
      }
      for (const alt of match.idAlt || []) {
        if (!answers.includes(alt)) {
          answers.push(alt);
        }
      }
    }
    return answers;
  }

  function buildTokens(wordQueue, activeMode, activeDirection = "id-en") {
    const list = [];
    wordQueue.forEach((w, i) => {
      if (activeDirection === "en-id") {
        const primaryEn = w.en[0] || "";
        if (activeMode === "dengan") {
          list.push({ kind: "en", wordIdx: i, show: primaryEn, target: primaryEn, answers: [primaryEn], isWordEnd: false });
          list.push({ kind: "id", wordIdx: i, show: w.id, target: w.id, answers: [w.id], isWordEnd: true });
        } else {
          list.push({ kind: "id", wordIdx: i, show: primaryEn, target: null, answers: getIndonesianAnswers(w), isWordEnd: true });
        }
      } else if (activeMode === "dengan") {
        list.push({ kind: "id", wordIdx: i, show: w.id, target: w.id, answers: [w.id], isWordEnd: false });
        list.push({ kind: "en", wordIdx: i, show: w.en[0], target: w.en[0], answers: [w.en[0]], isWordEnd: true });
      } else {
        list.push({ kind: "en", wordIdx: i, show: w.id, target: null, answers: w.en, isWordEnd: true });
      }
    });
    return list;
  }

  function getReservedChars(token) {
    let maxLen = token.show.length;
    for (let i = 0; i < token.answers.length; i++) {
      if (token.answers[i].length > maxLen) {
        maxLen = token.answers[i].length;
      }
    }
    return maxLen;
  }

  function bestMatchingTarget(token, typedStr) {
    if (token.target !== null) return token.target;
    const answers = token.answers;
    if (!typedStr) return answers[0];

    const prefixMatches = answers.filter(a => a.startsWith(typedStr));
    if (prefixMatches.length > 0) {
      return prefixMatches.reduce((a, b) => (a.length <= b.length ? a : b));
    }

    let best = answers[0];
    let bestLcp = -1;
    for (const ans of answers) {
      let lcp = 0;
      while (lcp < typedStr.length && lcp < ans.length && typedStr[lcp] === ans[lcp]) {
        lcp++;
      }
      if (
        lcp > bestLcp ||
        (lcp === bestLcp && Math.abs(ans.length - typedStr.length) < Math.abs(best.length - typedStr.length))
      ) {
        bestLcp = lcp;
        best = ans;
      }
    }
    return best;
  }

  function shouldInsertSpace(token, typedStr) {
    if (!typedStr) return false;
    if (token.target !== null) {
      return token.target[typedStr.length] === " ";
    }
    if (token.answers.includes(typedStr)) return false;
    return token.answers.some(a => a.startsWith(`${typedStr} `));
  }

  function evaluateChars(token, typedStr, committed) {
    const target = bestMatchingTarget(token, typedStr);
    const ok = token.answers.includes(typedStr);
    let correct = 0;
    const cmpLen = Math.min(typedStr.length, target.length);
    for (let i = 0; i < cmpLen; i++) {
      if (typedStr[i] === target[i]) correct++;
    }
    const charTotal = committed
      ? (ok ? typedStr.length : Math.max(typedStr.length, target.length))
      : typedStr.length;
    return { ok, correct, total: charTotal };
  }

  function updatePromptLabel() {
    if (direction === "en-id") {
      if (mode === "dengan") {
        hintSynEl.style.display = "none";
        promptLabelEl.textContent = "Ketik menimpa aliran kata Inggris dan terjemahan Indonesianya.";
      } else {
        hintSynEl.style.display = "";
        promptLabelEl.textContent = "Ketik terjemahan bahasa Indonesia dari aliran kata Inggris.";
      }
      return;
    }

    if (mode === "dengan") {
      hintSynEl.style.display = "none";
      promptLabelEl.textContent = "Ketik menimpa aliran kata Indonesia dan terjemahan Inggrisnya.";
    } else {
      hintSynEl.style.display = "";
      promptLabelEl.textContent = "Ketik terjemahan bahasa Inggris dari aliran kata Indonesia.";
    }
  }

  function commonPrefixLength(a, b) {
    const len = Math.min(a.length, b.length);
    let i = 0;
    while (i < len && a[i] === b[i]) i++;
    return i;
  }

  function createLetterSpan(ch, clsName) {
    const span = document.createElement("span");
    span.className = ch === " " ? `${clsName} is-space` : clsName;
    span.textContent = ch;
    return span;
  }

  function fillLetters(meta, str, clsName) {
    const { lettersEl, letterSpans, letterStates, letterChars } = meta;
    const prevVisible = meta.visibleLen;
    const desiredLen = str.length;

    for (let i = desiredLen; i < prevVisible; i++) {
      letterSpans[i].style.display = "none";
    }

    let frag = null;
    for (let i = 0; i < desiredLen; i++) {
      const ch = str[i];
      const fullCls = ch === " " ? `${clsName} is-space` : clsName;
      if (i < letterSpans.length) {
        const span = letterSpans[i];
        if (i >= prevVisible) {
          span.style.display = "";
        }
        if (letterChars[i] !== ch) {
          span.textContent = ch;
          letterChars[i] = ch;
        }
        if (letterStates[i] !== fullCls) {
          span.className = fullCls;
          letterStates[i] = fullCls;
        }
      } else {
        const span = document.createElement("span");
        span.className = fullCls;
        span.textContent = ch;
        letterSpans.push(span);
        letterStates.push(fullCls);
        letterChars.push(ch);
        if (!frag) frag = document.createDocumentFragment();
        frag.appendChild(span);
      }
    }
    if (frag) {
      lettersEl.appendChild(frag);
    }
    meta.visibleLen = desiredLen;
  }


  function logicalTypedFor(idx) {
    if (idx === tIdx) return typed;
    if (idx < tIdx) return typedHistory[idx] || "";
    return "";
  }

  function logicalVisibleLen(idx) {
    const token = tokens[idx];
    if (!token) return 0;
    const wordTyped = logicalTypedFor(idx);
    if (mode === "dengan") {
      return token.show.length + Math.min(
        MAX_EXTRA,
        Math.max(0, wordTyped.length - token.show.length)
      );
    }
    if (!wordTyped) return token.show.length;
    const target = bestMatchingTarget(token, wordTyped);
    return Math.min(wordTyped.length, target.length + MAX_EXTRA);
  }

  function maxDisplayCharsFor(idx) {
    const token = tokens[idx];
    if (!token) return Number.POSITIVE_INFINITY;
    // Tanpa cap spasial: huruf ekstra boleh overflow/terpotong di ujung
    // baris seperti mesin ketik umumnya. Cap spasial lama membuat tombol
    // mati (dead key) untuk kata di ujung baris. Batasnya tetap
    // MAX_EXTRA huruf ekstra.
    const required = mode === "dengan"
      ? token.show.length
      : Math.max(token.show.length, wordMeta[idx]?.reservedChars || 0);
    return required + MAX_EXTRA;
  }

  function maxTypedLengthFor(idx) {
    const token = tokens[idx];
    if (!token) return 0;
    const required = mode === "dengan"
      ? token.target.length
      : Math.max(...token.answers.map(answer => answer.length));
    return Math.min(required + MAX_EXTRA, Math.max(required, maxDisplayCharsFor(idx)));
  }

  function ensureWordDom(idx) {
    const meta = wordMeta[idx];
    const token = tokens[idx];
    if (!meta || !token) return null;
    if (meta.wordEl) return meta.wordEl;

    const wordEl = document.createElement("div");
    wordEl.className = "word";
    wordEl.dataset.idx = String(idx);
    wordEl.dataset.kind = token.kind;
    const clueEl = document.createElement("span");
    clueEl.className = "word-clue";
    const lettersEl = document.createElement("span");
    lettersEl.className = "word-letters";
    wordEl.appendChild(clueEl);
    wordEl.appendChild(lettersEl);
    if (mode !== "dengan" && meta.reservedChars > 0) {
      wordEl.style.minWidth = `${meta.reservedChars * cachedChWidth}px`;
    }
    meta.wordEl = wordEl;
    meta.clueEl = clueEl;
    meta.lettersEl = lettersEl;
    meta.letterSpans = [];
    meta.letterStates = [];
    meta.letterChars = [];
    meta.view = "";
    meta.renderedTyped = "";
    meta.renderedTarget = "";
    meta.lastActive = false;
    meta.lastDone = false;
    meta.hasError = false;
    meta.showClue = false;
    meta.clueText = "";
    meta.visibleLen = 0;
    wordEls[idx] = wordEl;
    return wordEl;
  }

  function unmountWordDom(idx) {
    const meta = wordMeta[idx];
    if (!meta || !meta.wordEl) return;
    meta.wordEl.remove();
    meta.wordEl = null;
    meta.clueEl = null;
    meta.lettersEl = null;
    meta.letterSpans = [];
    meta.letterStates = [];
    meta.letterChars = [];
    meta.view = "";
    meta.renderedTyped = "";
    meta.renderedTarget = "";
    meta.lastActive = false;
    meta.lastDone = false;
    meta.hasError = false;
    meta.showClue = false;
    meta.clueText = "";
    meta.visibleLen = logicalVisibleLen(idx);
    wordEls[idx] = null;
  }

  function mountWindow(centerLine, force = false) {
    if (!lineGroups.length) {
      windowStartLine = 0;
      windowEndLine = -1;
      mountedLineEls.clear();
      lineEls = [];
      return;
    }
    const center = Math.min(
      lineGroups.length - 1,
      Math.max(0, Number.isFinite(centerLine) ? centerLine : 0)
    );
    const startLine = Math.max(0, center - WINDOW_LINES_BEFORE);
    const endLine = Math.min(lineGroups.length - 1, center + WINDOW_LINES_AFTER);
    if (!force && startLine === windowStartLine && endLine === windowEndLine &&
        mountedLineEls.size === endLine - startLine + 1) {
      return;
    }

    for (const [lineIdx, lineEl] of [...mountedLineEls.entries()]) {
      if (lineIdx < startLine || lineIdx > endLine) {
        for (const wordIdx of lineGroups[lineIdx]) unmountWordDom(wordIdx);
        lineEl.remove();
        mountedLineEls.delete(lineIdx);
      }
    }

    // Lepas semua baris jendela lalu pasang lagi berurutan. Elemen kata pada
    // baris yang tumpang tindih dipakai ulang; hanya baris baru yang dibuat.
    wordsEl.textContent = "";
    const frag = document.createDocumentFragment();
    lineEls = [];
    for (let lineIdx = startLine; lineIdx <= endLine; lineIdx++) {
      let lineEl = mountedLineEls.get(lineIdx);
      if (!lineEl) {
        lineEl = document.createElement("div");
        lineEl.className = "line";
        lineEl.dataset.line = String(lineIdx);
        mountedLineEls.set(lineIdx, lineEl);
      }
      lineEl.style.top = `${lineTops[lineIdx] || 0}px`;
      // Kosongkan baris pakai-ulang: setelah regrouping (resize/font),
      // kata yang pindah grup harus hilang, bukan tertinggal di depan.
      lineEl.textContent = "";
      for (const wordIdx of lineGroups[lineIdx]) {
        lineEl.appendChild(ensureWordDom(wordIdx));
      }
      lineEls.push(lineEl);
      frag.appendChild(lineEl);
    }
    wordsEl.appendChild(frag);
    windowStartLine = startLine;
    windowEndLine = endLine;

    for (let lineIdx = startLine; lineIdx <= endLine; lineIdx++) {
      for (const wordIdx of lineGroups[lineIdx]) renderWord(wordIdx);
    }
  }

  function ensureWindowForActiveToken(force = false) {
    mountWindow(wordLineIdx[tIdx] ?? 0, force);
  }

  function syncWordWidthAndShift(idx) {
    const meta = wordMeta[idx];
    const token = tokens[idx];
    if (!meta || !token) return;
    let diffCount = 0;
    if (mode === "dengan") {
      diffCount = meta.visibleLen - token.show.length;
    } else if (meta.view === "tanpa-typed") {
      const reservedChars = meta.reservedChars || token.show.length;
      diffCount = Math.max(0, meta.visibleLen - reservedChars);
    }
    const expectedWidth = meta.baseWidth + diffCount * cachedChWidth;
    const delta = expectedWidth - meta.currentWidth;
    if (Math.abs(delta) > 0.01) {
      meta.currentWidth = expectedWidth;
      const line = wordLineIdx[idx];
      for (let k = idx + 1; k < wordMeta.length && wordLineIdx[k] === line; k++) {
        wordMeta[k].wordLeft += delta;
      }
    }
  }

  function renderWord(idx) {
    const meta = wordMeta[idx];
    const token = tokens[idx];
    if (!meta || !token) return;
    if (!meta.wordEl) {
      meta.visibleLen = logicalVisibleLen(idx);
      return;
    }

    const { wordEl, clueEl, lettersEl, letterSpans, letterStates, letterChars } = meta;
    const isActive = idx === tIdx;
    const isDone = idx < tIdx;
    const wordTyped = isActive ? typed : (isDone ? (typedHistory[idx] || "") : "");

    if (meta.lastActive !== isActive) {
      wordEl.classList.toggle("active", isActive);
      meta.lastActive = isActive;
    }
    if (meta.lastDone !== isDone) {
      wordEl.classList.toggle("done", isDone);
      meta.lastDone = isDone;
    }

    if (mode === "dengan") {
      if (meta.showClue) {
        wordEl.classList.remove("show-clue");
        meta.showClue = false;
      }
      const target = token.show;
      if (meta.view !== "dengan") {
        fillLetters(meta, target, "letter");
        meta.view = "dengan";
        meta.renderedTyped = "";
      }

      const prevTyped = meta.renderedTyped;
      const prevVisible = meta.visibleLen;
      const extraCount = Math.min(Math.max(0, wordTyped.length - target.length), MAX_EXTRA);
      const desiredLen = Math.min(target.length + extraCount, maxDisplayCharsFor(idx));

      for (let i = desiredLen; i < prevVisible; i++) {
        letterSpans[i].style.display = "none";
      }

      const prefix = commonPrefixLength(prevTyped, wordTyped);
      const targetStart = Math.min(prefix, target.length);
      const targetEnd = Math.min(Math.max(prevTyped.length, wordTyped.length), target.length);

      for (let i = targetStart; i < targetEnd; i++) {
        const ch = target[i];
        let cls = "letter";
        if (i < wordTyped.length) {
          cls = wordTyped[i] === ch ? "letter ok" : "letter bad";
        }
        const fullCls = ch === " " ? `${cls} is-space` : cls;
        if (letterStates[i] !== fullCls) {
          letterSpans[i].className = fullCls;
          letterStates[i] = fullCls;
        }
      }

      for (let i = Math.max(target.length, prefix); i < desiredLen; i++) {
        const ch = wordTyped[i];
        const fullCls = ch === " " ? "letter bad extra is-space" : "letter bad extra";
        if (i < letterSpans.length) {
          const span = letterSpans[i];
          if (i >= prevVisible) {
            span.style.display = "";
          }
          if (letterChars[i] !== ch) {
            span.textContent = ch;
            letterChars[i] = ch;
          }
          if (letterStates[i] !== fullCls) {
            span.className = fullCls;
            letterStates[i] = fullCls;
          }
        } else {
          const span = createLetterSpan(ch, "letter bad extra");
          letterSpans.push(span);
          letterStates.push(fullCls);
          letterChars.push(ch);
          lettersEl.appendChild(span);
        }
      }

      meta.visibleLen = desiredLen;
      meta.renderedTyped = wordTyped;

      const hasError = isDone && wordTyped !== target;
      if (meta.hasError !== hasError) {
        wordEl.classList.toggle("has-error", hasError);
        meta.hasError = hasError;
      }
      syncWordWidthAndShift(idx);
      return;
    }

    // Mode Tanpa Terjemahan:
    // Kata petunjuk tampil kecil di atas saat diketik, dan teks pengguna menggantikan tampilan kata di aliran.
    if (!isDone && wordTyped.length === 0) {
      if (meta.showClue) {
        wordEl.classList.remove("show-clue");
        meta.showClue = false;
      }
      if (meta.clueText !== "") {
        clueEl.textContent = "";
        meta.clueText = "";
      }
      if (meta.hasError) {
        wordEl.classList.remove("has-error");
        meta.hasError = false;
      }
      if (meta.view !== "tanpa-prompt") {
        fillLetters(meta, token.show, "letter");
        meta.view = "tanpa-prompt";
        meta.renderedTyped = "";
        meta.renderedTarget = "";
      }
      syncWordWidthAndShift(idx);
      return;
    }

    if (isDone && wordTyped.length === 0) {
      if (meta.showClue) {
        wordEl.classList.remove("show-clue");
        meta.showClue = false;
      }
      if (meta.clueText !== "") {
        clueEl.textContent = "";
        meta.clueText = "";
      }
      if (meta.view !== "tanpa-empty") {
        fillLetters(meta, token.show, "letter bad");
        meta.view = "tanpa-empty";
        meta.renderedTyped = "";
        meta.renderedTarget = "";
      }
      if (!meta.hasError) {
        wordEl.classList.add("has-error");
        meta.hasError = true;
      }
      syncWordWidthAndShift(idx);
      return;
    }

    if (!meta.showClue) {
      wordEl.classList.add("show-clue");
      meta.showClue = true;
    }
    if (meta.clueText !== token.show) {
      clueEl.textContent = token.show;
      meta.clueText = token.show;
    }

    if (meta.view !== "tanpa-typed") {
      meta.view = "tanpa-typed";
      meta.renderedTyped = "";
      meta.renderedTarget = "";
    }

    const target = bestMatchingTarget(token, wordTyped);
    const prevVisible = meta.visibleLen;
    const desiredLen = Math.min(
      wordTyped.length,
      target.length + MAX_EXTRA,
      maxDisplayCharsFor(idx)
    );

    for (let i = desiredLen; i < prevVisible; i++) {
      letterSpans[i].style.display = "none";
    }

    const prevTyped = meta.renderedTyped;
    const targetChanged = meta.renderedTarget === "" || target !== meta.renderedTarget;
    const start = targetChanged ? 0 : commonPrefixLength(prevTyped, wordTyped);

    for (let i = start; i < desiredLen; i++) {
      const ch = wordTyped[i];
      let cls = "letter bad";
      if (i >= target.length) {
        cls = "letter bad extra";
      } else if (ch === target[i]) {
        cls = "letter ok";
      }
      const fullCls = ch === " " ? `${cls} is-space` : cls;
      if (i < letterSpans.length) {
        const span = letterSpans[i];
        if (i >= prevVisible) {
          span.style.display = "";
        }
        if (letterChars[i] !== ch) {
          span.textContent = ch;
          letterChars[i] = ch;
        }
        if (letterStates[i] !== fullCls) {
          span.className = fullCls;
          letterStates[i] = fullCls;
        }
      } else {
        const span = createLetterSpan(ch, cls);
        letterSpans.push(span);
        letterStates.push(fullCls);
        letterChars.push(ch);
        lettersEl.appendChild(span);
      }
    }

    meta.visibleLen = desiredLen;
    meta.renderedTyped = wordTyped;
    meta.renderedTarget = target;

    let hasError = false;
    if (isDone) {
      hasError = !token.answers.includes(wordTyped);
    }
    if (meta.hasError !== hasError) {
      wordEl.classList.toggle("has-error", hasError);
      meta.hasError = hasError;
    }
    syncWordWidthAndShift(idx);
  }

  function measureCharWidth(parentEl, fallbackFontSize) {
    const targetParent = parentEl || wordsEl;
    const rawSize = wordsEl && typeof getComputedStyle === "function"
      ? parseFloat(getComputedStyle(wordsEl).fontSize)
      : NaN;
    const fontSize = fallbackFontSize || (Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 24);
    if (!targetParent) return fontSize * 0.6;
    const probe = document.createElement("span");
    probe.className = "word-letters";
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.style.pointerEvents = "none";
    probe.textContent = "00000000000000000000";
    targetParent.appendChild(probe);
    const rectWidth = probe.getBoundingClientRect().width;
    probe.remove();
    return (rectWidth > 0 ? rectWidth / 20 : 0) || fontSize * 0.6;
  }

  function parseCssLength(value, fontSize, fallback) {
    const raw = String(value || "").trim();
    const amount = parseFloat(raw);
    if (!Number.isFinite(amount)) return fallback;
    if (raw.endsWith("em")) return amount * fontSize;
    return amount;
  }

  function layoutLines(premeasuredChWidth) {
    if (!tokens.length) {
      lineEls = [];
      lineGroups = [];
      mountedLineEls.clear();
      windowStartLine = 0;
      windowEndLine = -1;
      lineTops = [];
      wordLineIdx = [];
      wordsEl.style.height = "";
      return;
    }

    const containerWidth = wrapperEl.clientWidth || wordsEl.clientWidth;
    layoutContainerWidth = containerWidth;
    const wordsStyle = getComputedStyle(wordsEl);
    const fontSize = parseFloat(wordsStyle.fontSize) || 28;
    const chWidth = Number(premeasuredChWidth) > 0
      ? Number(premeasuredChWidth)
      : measureCharWidth(wordsEl, fontSize);
    cachedChWidth = chWidth;

    const clueSpacePx = parseCssLength(
      wordsStyle.getPropertyValue("--clue-space"), fontSize, 18
    );
    const letterLineHeightPx = parseCssLength(
      wordsStyle.getPropertyValue("--letter-line-height"), fontSize, 35
    );
    const rowGapPx = parseFloat(wordsStyle.rowGap) || parseCssLength(
      wordsStyle.getPropertyValue("--row-gap"), fontSize, 10
    );
    let wordGapPx = parseFloat(wordsStyle.columnGap);
    if (!Number.isFinite(wordGapPx)) {
      wordGapPx = parseCssLength(
        wordsStyle.getPropertyValue("--word-gap"), fontSize, fontSize * 0.5
      );
    }

    // Font monospace: grouping dan posisi semua token dihitung matematis.
    // DOM hanya dibuat untuk jendela baris di sekitar token aktif.
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const meta = wordMeta[i];
      const reservedChars = mode === "dengan"
        ? token.show.length
        : getReservedChars(token);
      meta.reservedChars = reservedChars;
      meta.visibleLen = logicalVisibleLen(i);
      if (meta.wordEl) {
        meta.wordEl.style.minWidth = mode === "dengan"
          ? ""
          : `${reservedChars * chWidth}px`;
      }
    }

    const groups = [];
    let currentGroup = [];
    let currentWidth = 0;
    const maxLineWidth = containerWidth > 0
      ? Math.max(chWidth * 10, containerWidth - chWidth * 2.5)
      : chWidth * 48;

    for (let i = 0; i < tokens.length; i++) {
      const meta = wordMeta[i];
      const reservedChars = meta.reservedChars || tokens[i].show.length;
      const visibleChars = meta.visibleLen;
      const tokenWidth = Math.max(reservedChars, visibleChars) * chWidth;
      const nextWidth = currentGroup.length === 0
        ? tokenWidth
        : currentWidth + wordGapPx + tokenWidth;
      if (currentGroup.length > 0 && nextWidth > maxLineWidth) {
        groups.push(currentGroup);
        currentGroup = [i];
        currentWidth = tokenWidth;
      } else {
        currentGroup.push(i);
        currentWidth = nextWidth;
      }
    }
    if (currentGroup.length > 0) groups.push(currentGroup);

    lineGroups = groups;
    wordLineIdx = new Array(tokens.length).fill(0);
    const lineHeightPx = clueSpacePx + letterLineHeightPx + 2;
    const lineStepPx = lineHeightPx + rowGapPx;
    layoutLineStepPx = lineStepPx;
    lineTops = groups.map((_, lineIdx) => lineIdx * lineStepPx);
    wrapperEl.style.height = `${Math.round(lineHeightPx * 3 + rowGapPx * 2)}px`;
    wordsEl.style.height = groups.length
      ? `${lineTops[groups.length - 1] + lineHeightPx}px`
      : "";

    groups.forEach((indices, lIdx) => {
      let wordLeft = 0;
      for (const wordIdx of indices) {
        const meta = wordMeta[wordIdx];
        const reservedChars = meta.reservedChars || tokens[wordIdx].show.length;
        const baseWidth = reservedChars * chWidth;
        const currentWidth = Math.max(baseWidth, meta.visibleLen * chWidth);
        wordLineIdx[wordIdx] = lIdx;
        meta.wordLeft = wordLeft;
        meta.wordTop = lineTops[lIdx];
        meta.baseWidth = baseWidth;
        meta.currentWidth = currentWidth;
        meta.letterLefts = Array.from(
          { length: meta.visibleLen }, (_, j) => j * chWidth
        );
        meta.letterRights = Array.from(
          { length: meta.visibleLen }, (_, j) => (j + 1) * chWidth
        );
        wordLeft += currentWidth + wordGapPx;
      }
    });

    const caretStyle = typeof getComputedStyle === "function"
      ? getComputedStyle(caretEl)
      : null;
    caretWidth = parseFloat(caretStyle && caretStyle.width) || fontSize * 0.1;
    caretHeight = parseFloat(caretStyle && caretStyle.height) || fontSize * 1.2;
    cachedLetterTop = clueSpacePx;
    cachedLetterHeight = letterLineHeightPx;

    // Layout baru dapat mengubah grouping; paksa jendela dibangun ulang dari
    // cache posisi terbaru, tetap hanya beberapa baris DOM.
    ensureWindowForActiveToken(true);
  }

  function renderAllWords() {
    // Meta logis untuk semua token, DOM hanya untuk jendela aktif.
    for (const meta of wordMeta) {
      if (meta && meta.wordEl) meta.wordEl.remove();
    }
    for (const lineEl of mountedLineEls.values()) lineEl.remove();
    mountedLineEls.clear();
    windowStartLine = 0;
    windowEndLine = -1;
    lineEls = [];
    lineGroups = [];
    wordEls = new Array(tokens.length).fill(null);
    wordMeta = tokens.map(token => ({
      wordEl: null,
      clueEl: null,
      lettersEl: null,
      letterSpans: [],
      letterStates: [],
      letterChars: [],
      visibleLen: mode === "dengan" ? token.show.length : token.show.length,
      letterLefts: [],
      letterRights: [],
      view: "",
      renderedTyped: "",
      renderedTarget: "",
      lastActive: false,
      lastDone: false,
      hasError: false,
      showClue: false,
      clueText: "",
      wordLeft: 0,
      wordTop: 0,
      baseWidth: 0,
      currentWidth: 0,
      reservedChars: 0
    }));

    layoutLines();
  }

  function pauseBlink() {
    if (isBlinking) {
      caretEl.classList.remove("blink");
      isBlinking = false;
    }
    blinkDeadlineAt = Date.now() + CARET_BLINK_IDLE_MS;
    if (blinkTimerId !== null) return;
    const scheduleBlinkCheck = () => {
      const remaining = blinkDeadlineAt - Date.now();
      if (remaining > 0) {
        blinkTimerId = setTimeout(scheduleBlinkCheck, remaining);
        return;
      }
      blinkTimerId = null;
      if (!finished) {
        caretEl.classList.add("blink");
        isBlinking = true;
      }
    };
    blinkTimerId = setTimeout(scheduleBlinkCheck, CARET_BLINK_IDLE_MS);
  }

  function prefersReducedMotion() {
    return Boolean(reducedMotionQuery && reducedMotionQuery.matches);
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function cancelCaretAnimation() {
    if (caretAnimRaf !== null) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(caretAnimRaf);
      caretAnimRaf = null;
    }
    caretAnimLastTs = 0;
    caretAnimVX = 0;
    caretAnimVY = 0;
    scrollAnimActive = false;
    pendingLineSnap = false;
  }

  function writeCaretTransform(x, y) {
    const rx = round2(x);
    const ry = round2(y);
    if (rx !== lastWrittenCaretX || ry !== lastWrittenCaretY) {
      lastWrittenCaretX = rx;
      lastWrittenCaretY = ry;
      caretEl.style.transform = `translate3d(${rx}px, ${ry}px, 0)`;
    }
  }

  function writeScrollTransform(y) {
    const ry = round2(y);
    if (ry !== lastWrittenScrollY) {
      lastWrittenScrollY = ry;
      wordsStageEl.style.transform = `translate3d(0, ${-ry}px, 0)`;
    }
  }

  // Ease-out lunak pangkat 1,5 selama 160ms. Kubik 125ms lama terukur:
  // frame mati lalu lompat 22,6px (35% pitch 65px) dalam satu frame,
  // 78% jarak habis dalam 3 frame. Profil baru: langkah pertama ~15%
  // pitch, menyebar ~10 frame.
  function easeLineScroll(progress) {
    const p = Math.min(1, Math.max(0, progress));
    return 1 - Math.pow(1 - p, 1.5);
  }

  // Easing front-loaded ease-out kubik: frame pertama menempuh 42,1%
  // jarak (simetris lama hanya 12,7%), sehingga caret terasa sudah sampai
  // sebelum ketukan berikutnya di kecepatan laptop. Terukur lag median
  // 14,13/29,51/58,01px pada 50/30/16ms per ketuk, dari 35,66/73,82/
  // 132,44px. Durasi tween100 tetap pilihan pemilik. Implementasi sendiri.
  function easeCaretTween(progress) {
    // inOut pangkat 1,25 simetris, profil smoothCaret medium Monkeytype.
    // Implementasi sendiri dari rumus easing standar.
    const p = Math.min(1, Math.max(0, progress));
    return p < 0.5
      ? Math.pow(2 * p, 1.25) / 2
      : 1 - Math.pow(-2 * p + 2, 1.25) / 2;
  }

  // Pilihan model caret hanya lewat query URL saat muat halaman:
  // ?caret=tween100 (default, pilihan pemilik) | spring | tween85 | tween150.
  // Nilai lain jatuh ke tween100. Tidak ada UI terlihat untuk A/B ini.
  function setCaretMode(nextMode) {
    if (
      nextMode !== "spring" &&
      !Object.prototype.hasOwnProperty.call(CARET_TWEEN_DURATIONS, nextMode)
    ) return false;
    caretMode = nextMode;
    caretTweenDurationMs = CARET_TWEEN_DURATIONS[nextMode] || 100;
    cancelCaretAnimation();
    scrollVisualY = scrollTargetY;
    writeScrollTransform(scrollVisualY);
    caretAnimX = caretTargetX;
    caretAnimY = caretTargetY;
    caretTweenFromX = caretTargetX;
    caretTweenFromY = caretTargetY;
    caretTweenStartTs = 0;
    caretAnimReady = true;
    writeCaretTransform(caretTargetX, caretTargetY);
    return true;
  }

  function stepCaretAnimation(ts) {
    caretAnimRaf = null;
    if (!caretVisible || finished) {
      caretAnimVX = 0;
      caretAnimVY = 0;
      caretAnimLastTs = 0;
      scrollAnimActive = false;
      return;
    }

    const now = typeof ts === "number"
      ? ts
      : (typeof performance !== "undefined" ? performance.now() : Date.now());
    let dt = caretAnimLastTs > 0 ? (now - caretAnimLastTs) / 1000 : 1 / 60;
    caretAnimLastTs = now;
    if (!(dt > 0)) dt = 1 / 60;
    if (dt > CARET_MAX_FRAME_DT) dt = CARET_MAX_FRAME_DT;

    if (pendingLineSnap) {
      // Snap X caret dan penulisan scroll pertama terjadi di frame rAF
      // yang sama, dengan timestamp frame ini sebagai awal scroll.
      pendingLineSnap = false;
      // Clock digeser satu frame: frame snap ini sudah menulis langkah
      // scroll pertama, bukan frame mati di posisi lama.
      scrollAnimStartTs = now - dt * 1000;
      caretAnimX = caretTargetX;
      caretAnimVX = 0;
      caretAnimY = caretTargetY - (scrollTargetY - scrollVisualY);
      caretAnimVY = 0;
      caretTweenFromY = caretAnimY;
      writeCaretTransform(caretAnimX, caretAnimY);
    }

    if (scrollAnimActive) {
      const progress = (now - scrollAnimStartTs) / LINE_SCROLL_DURATION_MS;
      if (progress >= 1) {
        scrollVisualY = scrollTargetY;
        scrollAnimActive = false;
      } else {
        scrollVisualY = scrollAnimFromY +
          (scrollTargetY - scrollAnimFromY) * easeLineScroll(progress);
      }
      writeScrollTransform(scrollVisualY);
      // Caret berada di dalam stage. Y caret mengikuti selisih scroll yang
      // sama, sehingga posisi visualnya stabil sementara kata meluncur.
      caretAnimY = caretTargetY - (scrollTargetY - scrollVisualY);
      caretAnimVY = 0;
    }

    if (caretMode !== "spring") {
      if (!caretTweenStartTs) caretTweenStartTs = now;
      const progress = (now - caretTweenStartTs) / caretTweenDurationMs;
      const eased = easeCaretTween(progress);
      caretAnimX = caretTweenFromX + (caretTargetX - caretTweenFromX) * eased;
      if (!scrollAnimActive) {
        caretAnimY = caretTweenFromY + (caretTargetY - caretTweenFromY) * eased;
      }
      caretAnimVX = 0;
      caretAnimVY = 0;
      if (!scrollAnimActive && progress >= 1) {
        caretAnimX = caretTargetX;
        caretAnimY = caretTargetY;
        caretTweenFromX = caretTargetX;
        caretTweenFromY = caretTargetY;
        caretTweenStartTs = 0;
        caretAnimLastTs = 0;
        writeCaretTransform(caretTargetX, caretTargetY);
        return;
      }
      writeCaretTransform(caretAnimX, caretAnimY);
      if (typeof requestAnimationFrame === "function") {
        caretAnimRaf = requestAnimationFrame(stepCaretAnimation);
      }
      return;
    }

    const w = CARET_SPRING_OMEGA;
    const decay = Math.exp(-w * dt);

    const dx = caretAnimX - caretTargetX;
    const bx = caretAnimVX + w * dx;
    let nx = caretTargetX + (dx + bx * dt) * decay;
    let nvx = (caretAnimVX - w * bx * dt) * decay;

    let ny = caretAnimY;
    let nvy = caretAnimVY;
    if (!scrollAnimActive) {
      const dy = caretAnimY - caretTargetY;
      const by = caretAnimVY + w * dy;
      ny = caretTargetY + (dy + by * dt) * decay;
      nvy = (caretAnimVY - w * by * dt) * decay;
    }

    // Lompatan jauh (pindah kata atau sisa ruang reserved) tetap dibatasi agar tidak teleport.
    const stepX = nx - caretAnimX;
    const stepY = ny - caretAnimY;
    const stepLen = Math.hypot(stepX, stepY);
    const maxStep = CARET_MAX_SPEED * dt;
    if (stepLen > maxStep && stepLen > 0) {
      const k = maxStep / stepLen;
      nx = caretAnimX + stepX * k;
      ny = caretAnimY + stepY * k;
      nvx = (nx - caretAnimX) / dt;
      nvy = scrollAnimActive ? 0 : (ny - caretAnimY) / dt;
    }

    caretAnimX = nx;
    caretAnimY = ny;
    caretAnimVX = nvx;
    caretAnimVY = nvy;

    const dist = Math.hypot(caretTargetX - caretAnimX, caretTargetY - caretAnimY);
    const speed = Math.hypot(caretAnimVX, caretAnimVY);
    if (!scrollAnimActive && dist <= CARET_SETTLE_DISTANCE && speed <= CARET_SETTLE_SPEED) {
      caretAnimX = caretTargetX;
      caretAnimY = caretTargetY;
      caretAnimVX = 0;
      caretAnimVY = 0;
      caretAnimLastTs = 0;
      writeCaretTransform(caretTargetX, caretTargetY);
      return;
    }

    writeCaretTransform(caretAnimX, caretAnimY);
    if (typeof requestAnimationFrame === "function") {
      caretAnimRaf = requestAnimationFrame(stepCaretAnimation);
    } else {
      scrollVisualY = scrollTargetY;
      scrollAnimActive = false;
      writeScrollTransform(scrollVisualY);
      caretAnimX = caretTargetX;
      caretAnimY = caretTargetY;
      caretAnimVX = 0;
      caretAnimVY = 0;
      caretAnimReady = true;
      writeCaretTransform(caretTargetX, caretTargetY);
    }
  }

  function ensureCaretAnimation() {
    if (caretAnimRaf !== null) return;
    if (typeof requestAnimationFrame !== "function") {
      scrollVisualY = scrollTargetY;
      scrollAnimActive = false;
      writeScrollTransform(scrollVisualY);
      caretAnimX = caretTargetX;
      caretAnimY = caretTargetY;
      caretAnimVX = 0;
      caretAnimVY = 0;
      caretAnimReady = true;
      writeCaretTransform(caretTargetX, caretTargetY);
      return;
    }
    caretAnimRaf = requestAnimationFrame(stepCaretAnimation);
  }

  function cancelCaretMotion() {
    cancelCaretAnimation();
  }

  function updateCaretAndScroll(instant = false) {
    const meta = wordMeta[tIdx];
    const token = tokens[tIdx];
    if (!meta || !token || finished) {
      cancelCaretMotion();
      caretAnimReady = false;
      if (caretVisible) {
        caretEl.style.display = "none";
        caretVisible = false;
      }
      return;
    }

    if (!caretVisible) {
      caretEl.style.display = "block";
      caretVisible = true;
    }

    const nextActiveLine = wordLineIdx[tIdx] ?? 0;
    const scrollLine = Math.max(0, nextActiveLine - 1);
    const nextScrollY = lineTops[scrollLine] || 0;

    // Target caret selalu dari cache metrik layout. Tidak ada pembacaan
    // getBoundingClientRect pada jalur ketik.
    const caretHalfW = caretWidth / 2;
    let relX = 0;
    if (mode === "dengan") {
      relX = Math.min(typed.length, meta.visibleLen) * cachedChWidth;
    } else if (typed.length > 0) {
      const target = meta.renderedTyped === typed
        ? meta.renderedTarget
        : bestMatchingTarget(token, typed);
      const displayedLen = Math.min(typed.length, target.length + MAX_EXTRA);
      relX = displayedLen * cachedChWidth;
    }
    const rawX = meta.wordLeft + relX;
    const rawY = meta.wordTop + cachedLetterTop + (cachedLetterHeight - caretHeight) / 2;
    const nextCaretX = round2(rawX - caretHalfW);
    const nextCaretY = round2(rawY);
    const scrollPx = round2(nextScrollY);

    const reduced = prefersReducedMotion();
    const lineChanged = activeLine !== -1 && nextActiveLine !== activeLine;
    const snapAll = instant || reduced || !caretAnimReady;
    const previousScrollTargetY = scrollTargetY;
    const previousCaretTargetX = caretTargetX;
    const previousCaretTargetY = caretTargetY;
    scrollTargetY = scrollPx;
    caretTargetX = nextCaretX;
    caretTargetY = nextCaretY;

    if (snapAll) {
      cancelCaretAnimation();
      scrollVisualY = scrollPx;
      writeScrollTransform(scrollVisualY);
      caretAnimX = caretTargetX;
      caretAnimY = caretTargetY;
      caretAnimVX = 0;
      caretAnimVY = 0;
      caretTweenFromX = caretTargetX;
      caretTweenFromY = caretTargetY;
      caretTweenStartTs = 0;
      caretAnimReady = true;
      writeCaretTransform(caretTargetX, caretTargetY);
    } else if (lineChanged && Math.abs(scrollPx - scrollVisualY) > 0.01) {
      // Antrekan snap X + awal scroll ke frame rAF pertama (lihat
      // pendingLineSnap di stepCaretAnimation). Snap sinkron di handler
      // membuat caret melompat 5,6-29,5ms sebelum stage terlihat bergerak.
      scrollAnimFromY = scrollVisualY;
      scrollAnimActive = true;
      pendingLineSnap = true;
      caretTweenFromX = caretTargetX;
      caretTweenStartTs = 0;
      ensureCaretAnimation();
    } else {
      if (lineChanged && nextActiveLine > activeLine) {
        // Termasuk baris 0 -> 1 yang scroll-nya tetap 0: X tidak boleh
        // meluncur dari ujung kanan ke awal baris berikutnya. Sebaliknya
        // backspace ke kata di baris atas meluncur (glide), bukan snap;
        // bila scroll ikut berubah, pendingLineSnap di atas yang menangani.
        caretAnimX = caretTargetX;
        caretAnimVX = 0;
      }
      if (
        (!scrollAnimActive && Math.abs(scrollPx - scrollVisualY) > 0.01) ||
        (scrollAnimActive && scrollPx !== previousScrollTargetY)
      ) {
        // Perubahan scroll tanpa pindah baris aktif (mis. target berubah
        // karena layout) memakai clock yang sama dengan pindah baris:
        // digeser satu frame agar frame pertama langsung bergerak.
        scrollAnimFromY = scrollVisualY;
        scrollAnimStartTs = (typeof performance !== "undefined"
          ? performance.now()
          : Date.now()) - 1000 / 60;
        scrollAnimActive = true;
        caretAnimY = caretTargetY - (scrollTargetY - scrollVisualY);
        caretAnimVY = 0;
      }
      if (
        caretMode !== "spring" &&
        (caretTargetX !== previousCaretTargetX || caretTargetY !== previousCaretTargetY)
      ) {
        // Retarget dari posisi visual saat ini; velocity tween lama dibuang.
        caretTweenFromX = caretAnimX;
        caretTweenFromY = caretAnimY;
        caretTweenStartTs = typeof performance !== "undefined"
          ? performance.now()
          : Date.now();
      }
      ensureCaretAnimation();
    }

    currentScrollY = nextScrollY;
    if (nextActiveLine !== activeLine || instant) {
      activeLine = nextActiveLine;
      positionHiddenInput(true);
    }

    lastCaretX = nextCaretX;
    lastCaretY = nextCaretY;
  }

  function cancelTypingRender() {
    if (typingRenderRaf !== null) {
      cancelAnimationFrame(typingRenderRaf);
      typingRenderRaf = null;
    }
    pendingTypingWords.clear();
  }

  function flushRender() {
    if (typingRenderRaf !== null) {
      cancelAnimationFrame(typingRenderRaf);
      typingRenderRaf = null;
    }
    if (pendingTypingWords.size === 0) return;
    const wordIndices = Array.from(pendingTypingWords);
    pendingTypingWords.clear();
    if (tIdx < tokens.length) ensureWindowForActiveToken();
    for (let i = 0; i < wordIndices.length; i++) {
      renderWord(wordIndices[i]);
    }
    updateCaretAndScroll(false);
  }

  function renderTypingSync(wordIndices) {
    if (wordIndices) {
      for (let i = 0; i < wordIndices.length; i++) {
        pendingTypingWords.add(wordIndices[i]);
      }
    }
    if (deferTypingFlush) {
      return;
    }
    flushRender();
  }

  function ensureTimer() {
    if (raceState || startedAt !== null) return;
    startedAt = Date.now();
    document.body.classList.add("is-started");
    timerId = setInterval(() => {
      const elapsedMs = Date.now() - startedAt;
      const timeText = fmtTime(elapsedMs);
      if (timeText !== lastTimeText) {
        statTimeEl.textContent = timeText;
        lastTimeText = timeText;
      }
      updateLiveStats(elapsedMs);
    }, 200);
  }

  function updateLiveStats(elapsedMs) {
    if (!statWpmEl || !statAccEl) return;
    const mins = elapsedMs / 60000;
    let liveCorrect = correctChars;
    const active = tokens[tIdx];
    if (active && typed.length > 0) {
      liveCorrect += evaluateChars(active, typed, false).correct;
    }
    statWpmEl.textContent = mins > 0 ? Math.round((liveCorrect / 5) / mins) : 0;
    statAccEl.textContent = keyTotal > 0
      ? `${Math.round((keyCorrect / keyTotal) * 100)}%`
      : "100%";
  }

  function stopTimer() {
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function finish() {
    if (raceState) {
      finishRace();
      return;
    }
    cancelTypingRender();
    finished = true;
    document.body.classList.remove("is-started");
    flushCollectionState();
    cancelCaretMotion();
    stopTimer();
    if (blinkTimerId !== null) {
      clearTimeout(blinkTimerId);
      blinkTimerId = null;
    }
    caretEl.classList.remove("blink");
    isBlinking = false;
    if (caretVisible) {
      caretEl.style.display = "none";
      caretVisible = false;
    }

    const elapsed = startedAt ? Date.now() - startedAt : 0;
    const mins = elapsed / 60000;
    const wordTotal = queue.length;

    resTimeEl.textContent = fmtTime(elapsed);
    resWpmEl.textContent = mins > 0 ? Math.round((correctChars / 5) / mins) : 0;
    resAccEl.textContent = keyTotal > 0 ? `${Math.round((keyCorrect / keyTotal) * 100)}%` : "0%";
    resCorrectEl.textContent = `${correctWords}/${wordTotal}`;
    missedEl.innerHTML = missed.length
      ? "Yang perlu diulang:<br>" +
        missed
          .map(w => {
            if (direction === "en-id") {
              const idAnswers = mode === "tanpa" ? getIndonesianAnswers(w) : [w.id];
              return `<b>${escapeHtml(w.en[0] || "")}</b> → <span class="en">${idAnswers.map(escapeHtml).join(" / ")}</span>`;
            }
            return `<b>${escapeHtml(w.id)}</b> → <span class="en">${w.en.map(escapeHtml).join(" / ")}</span>`;
          })
          .join("<br>")
      : "Sempurna, semua kata benar.";

    if (retryMissedBtnEl) {
      const missedCount = missed.length;
      retryMissedBtnEl.hidden = missedCount === 0;
      retryMissedBtnEl.textContent = `Ulangi yang Salah (${missedCount})`;
    }

    updateProgress();
    document.body.classList.remove("keyboard-open");
    keyboardOpen = false;
    gameEl.style.display = "none";
    resultEl.style.display = "block";
  }

  function commitToken() {
    const t = tokens[tIdx];
    if (!t || finished) return;

    const result = evaluateChars(t, typed, true);
    correctChars += result.correct;
    totalChars += result.total;
    typedHistory[tIdx] = typed;
    committedResults[tIdx] = result;

    if (!result.ok) {
      wordFailed[t.wordIdx] = true;
    }

    if (t.isWordEnd) {
      raceCompletedWords++;
      const completedWord = queue[t.wordIdx];
      if (completedWord && !raceState) {
        recordCompletedWord(completedWord.id);
      }
      if (!wordFailed[t.wordIdx]) {
        correctWords++;
      } else {
        missed.push(completedWord);
      }
    }

    const prevIdx = tIdx;
    tIdx++;
    typed = "";
    updateProgress();

    if (tIdx >= tokens.length) {
      renderWord(prevIdx);
      if (raceState) {
        notifyRaceProgress(true);
        finishRace();
      } else {
        finish();
      }
    } else {
      pauseBlink();
      renderTypingSync([prevIdx, tIdx]);
      if (raceState) notifyRaceProgress(true);
    }
  }

  function start(reuseQueue = false, customQueue = null, options = {}) {
    if (raceState && !options.race) return;
    if (composingInput) compositionSuppressed = true;
    composingInput = false;
    compositionBaseTyped = "";
    compositionText = "";
    cancelTypingRender();
    initialStartDone = true;
    if (resizeTimerId !== null) {
      clearTimeout(resizeTimerId);
      resizeTimerId = null;
    }
    flushCollectionState();

    const hasCustomQueue = Array.isArray(customQueue) && customQueue.length > 0;
    const isReusingExisting = !hasCustomQueue && reuseQueue && queue.length > 0;

    if (!hasCustomQueue && !isReusingExisting && !words.length) {
      cancelCaretMotion();
      stopTimer();
      queue = [];
      tokens = [];
      typedHistory = [];
      committedResults = [];
      wordFailed = [];
      wordEls = [];
      wordMeta = [];
      lineEls = [];
      lineGroups = [];
      mountedLineEls.clear();
      windowStartLine = 0;
      windowEndLine = -1;
      lineTops = [];
      wordLineIdx = [];
      wordsEl.style.height = "";
      tIdx = 0;
      typed = "";
      startedAt = null;
      finished = false;
      sessionIsRetryMissed = false;
      sessionSource = wordSource;
      lastTimeText = "0:00";
      statTimeEl.textContent = "0:00";
      gameEl.style.display = "";
      resultEl.style.display = "none";
      document.body.classList.remove("is-started");
      updateProgress();
      updateMobileSummary();
      resetTypingInput();
      updatePromptLabel();
      updatePoolNotice();
      if (caretVisible) {
        caretEl.style.display = "none";
        caretVisible = false;
      }
      currentScrollY = 0;
      scrollVisualY = 0;
      scrollTargetY = 0;
      scrollAnimActive = false;
      lastWrittenScrollY = NaN;
      wordsStageEl.classList.add("no-transition");
      writeScrollTransform(0);
      if (wordSource === "unmemorized") {
        const emptyText = collectionIds.length === 0
          ? "Buku Koleksi masih kosong. Selesaikan kata pada sesi tes dari Semua Bank untuk mencatatnya ke dalam koleksi."
          : "Semua kata di Buku Koleksi sudah ditandai hafal. Lepas centang di Buku Koleksi untuk melatihnya kembali.";
        wordsEl.innerHTML = `<div class="pool-empty"><p>${escapeHtml(emptyText)}</p><button type="button" class="pool-empty-action" data-action="switch-to-bank">Kembali ke Semua Bank</button></div>`;
      } else {
        const levelName = LEVEL_LABELS[level] || "";
        wordsEl.innerHTML = `<div class="pool-empty">Semua kosakata pada tingkat ${escapeHtml(levelName)} telah ditandai hafal. Lepas centang di Buku Koleksi untuk memunculkannya kembali.</div>`;
      }
      return;
    }

    cancelCaretMotion();
    if (hasCustomQueue) {
      sessionIsRetryMissed = !options.race;
      sessionSource = wordSource;
      queue = options.exactOrder ? [...customQueue] : shuffle(customQueue);
    } else if (!isReusingExisting) {
      sessionIsRetryMissed = false;
      sessionSource = wordSource;
      queue = shuffle(words).slice(0, Math.min(total, words.length));
    }

    tokens = buildTokens(queue, mode, direction);
    typedHistory = new Array(tokens.length).fill("");
    committedResults = new Array(tokens.length).fill(null);
    wordFailed = new Array(queue.length).fill(false);
    tIdx = 0;
    typed = "";
    startedAt = null;
    correctWords = 0;
    raceCompletedWords = 0;
    correctChars = 0;
    totalChars = 0;
    keyCorrect = 0;
    keyTotal = 0;
    missed = [];
    finished = false;
    activeLine = -1;
    currentScrollY = -1;
    scrollVisualY = 0;
    scrollTargetY = 0;
    scrollAnimActive = false;
    lastWrittenCaretX = NaN;
    lastWrittenCaretY = NaN;
    lastWrittenScrollY = NaN;
    caretAnimReady = false;
    lastCaretX = 0;
    lastCaretY = 0;

    stopTimer();
    if (statWpmEl) statWpmEl.textContent = "0";
    if (statAccEl) statAccEl.textContent = "100%";
    lastTimeText = "0:00";
    statTimeEl.textContent = "0:00";
    gameEl.style.display = "";
    resultEl.style.display = "none";
    document.body.classList.toggle("is-started", Boolean(options.race));
    updateProgress();
    updateMobileSummary();
    resetTypingInput();

    updatePromptLabel();
    updatePoolNotice();
    renderAllWords();
    updateCaretAndScroll(true);
    caretEl.classList.add("blink");
    isBlinking = true;
    positionHiddenInput(true);
    focusTypingInput();
  }

  function handleChar(ch) {
    if (finished || !tokens[tIdx]) return;
    if (raceState && (Date.now() < raceState.startAtLocal || Date.now() >= raceState.endsAtLocal)) return;
    if (ch === " ") {
      if (typed.length === 0) return;
      ensureTimer();
      if (shouldInsertSpace(tokens[tIdx], typed)) {
        if (typed.length >= maxTypedLengthFor(tIdx)) return;
        pauseBlink();
        typed += " ";
        renderTypingSync([tIdx]);
        if (raceState) notifyRaceProgress(false);
      } else {
        commitToken();
      }
      return;
    }

    if (/[a-zA-Z'-]/.test(ch)) {
      if (typed.length >= maxTypedLengthFor(tIdx)) return;
      ensureTimer();
      pauseBlink();
      const token = tokens[tIdx];
      const lower = ch.toLowerCase();
      const target = bestMatchingTarget(token, typed + lower);
      keyTotal++;
      if (target[typed.length] === lower) keyCorrect++;
      typed += lower;
      // Token terakhir yang persis benar langsung selesai, tanpa spasi ekstra.
      if (tIdx === tokens.length - 1 && token.answers.includes(typed)) {
        commitToken();
        return;
      }
      renderTypingSync([tIdx]);
      if (raceState) notifyRaceProgress(false);
    }
  }

  function resetTypingInput() {
    if (!inputEl || composingInput) return;
    // Sentinel spasi membuat backspace virtual tetap menghasilkan event
    // delete walaupun token aktif sudah kosong di state KosFly.
    inputEl.value = " ";
    try {
      if (typeof inputEl.setSelectionRange === "function") {
        inputEl.setSelectionRange(1, 1);
      }
    } catch (_) {}
  }

  function canAcceptTypingInput() {
    if (finished || bookOpen || practiceModeOpen || mobileSettingsOpen || !tokens[tIdx]) return false;
    if (raceState && (Date.now() < raceState.startAtLocal || Date.now() >= raceState.endsAtLocal)) {
      return false;
    }
    return true;
  }

  function normalizeInputText(text) {
    return String(text || "")
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/\u00a0/g, " ")
      .replace(/\r\n?/g, "\n");
  }

  function commitFromEnter() {
    if (!canAcceptTypingInput() || typed.length === 0) return;
    ensureTimer();
    pauseBlink();
    commitToken();
  }

  function handleTextInput(text, options = {}) {
    const normalized = normalizeInputText(text).slice(0, 128);
    if (!normalized || !canAcceptTypingInput()) return;
    deferTypingFlush = true;
    try {
      if (options.replaceCurrent) {
        // Autocorrect mengganti kata yang sedang diketik, bukan menambahkannya
        // di belakang kata lama. Hanya segmen sebelum spasi pertama yang
        // mengganti token aktif; sisanya diproses normal.
        const firstSpace = normalized.indexOf(" ");
        const replacement = firstSpace === -1 ? normalized : normalized.slice(0, firstSpace);
        typed = "";
        for (const ch of replacement) handleChar(ch);
        if (firstSpace !== -1) {
          for (const ch of normalized.slice(firstSpace)) {
            if (ch === "\n") commitFromEnter();
            else handleChar(ch);
            if (finished || bookOpen || practiceModeOpen) break;
          }
        }
        return;
      }
      for (const ch of normalized) {
        if (ch === "\n") commitFromEnter();
        else handleChar(ch);
        if (finished || bookOpen || practiceModeOpen) break;
      }
    } finally {
      deferTypingFlush = false;
      flushRender();
    }
  }

  function handleDeleteInput(kind) {
    if (!canAcceptTypingInput()) return;
    if (typed.length === 0) {
      // Backspace di awal kata masuk lagi ke kata sebelumnya, hanya bila
      // kata itu salah/belum lengkap. Kata yang sudah benar terkunci.
      const prevIdx = tIdx - 1;
      const prevToken = tokens[prevIdx];
      const prevResult = committedResults[prevIdx];
      if (!prevToken || !prevResult || prevResult.ok) return;
      // Rollback skor commit sebelumnya agar tidak dobel saat commit ulang.
      correctChars -= prevResult.correct;
      totalChars -= prevResult.total;
      if (prevToken.isWordEnd) {
        raceCompletedWords = Math.max(0, raceCompletedWords - 1);
        if (wordFailed[prevToken.wordIdx]) {
          const missedIdx = missed.lastIndexOf(queue[prevToken.wordIdx]);
          if (missedIdx !== -1) missed.splice(missedIdx, 1);
        } else {
          correctWords = Math.max(0, correctWords - 1);
        }
      }
      committedResults[prevIdx] = null;
      wordFailed[prevToken.wordIdx] = tokens.some((tok, i) =>
        tok.wordIdx === prevToken.wordIdx &&
        committedResults[i] && !committedResults[i].ok
      );
      const fromIdx = tIdx;
      tIdx = prevIdx;
      typed = typedHistory[prevIdx] || "";
      typedHistory[prevIdx] = "";
      typed = kind === "word" ? "" : typed.slice(0, -1);
      pauseBlink();
      updateProgress();
      renderTypingSync([prevIdx, fromIdx]);
      if (raceState) notifyRaceProgress(true);
      return;
    }
    typed = kind === "word" ? "" : typed.slice(0, -1);
    pauseBlink();
    renderTypingSync([tIdx]);
    if (raceState) notifyRaceProgress(false);
  }

  // Perilaku composition yang dipilih: teks interim tampil sebagai preview
  // di token aktif (caret ikut maju, seperti huruf yang sedang diketik),
  // tetapi belum final — skor/commit hanya dihitung dari hasil akhir.
  // Saat compositionend, state dikembalikan ke sebelum komposisi lalu teks
  // final diproses sekali lewat jalur normal; komposisi yang dibatalkan
  // (data kosong) mengembalikan token persis seperti semula.
  function setCompositionPreview(text) {
    const normalized = normalizeInputText(text)
      .replace(/[^a-zA-Z' -]/g, "")
      .toLowerCase();
    compositionText = normalized;
    if (!canAcceptTypingInput()) return;
    const base = compositionBaseTyped;
    const room = Math.max(0, maxTypedLengthFor(tIdx) - base.length);
    typed = base + normalized.slice(0, room);
    pauseBlink();
    renderTypingSync([tIdx]);
    if (raceState) notifyRaceProgress(false);
  }

  function finishComposition(text) {
    // data kosong berarti komposisi dibatalkan: jangan commit preview.
    // Bila browser mengirim teks final lewat input insertFromComposition
    // setelahnya, handler input yang memprosesnya sekali.
    const finalText = normalizeInputText(text == null ? compositionText : text);
    const base = compositionBaseTyped;
    composingInput = false;
    compositionText = "";
    compositionBaseTyped = "";
    compositionCommittedText = finalText;
    compositionCommittedAt = Date.now();

    if (!canAcceptTypingInput()) {
      typed = base;
      if (tokens[tIdx] && !finished) renderTypingSync([tIdx]);
      resetTypingInput();
      return;
    }
    // Kembalikan ke state sebelum komposisi, lalu proses hasil akhir lewat
    // jalur normal agar spasi, cap huruf ekstra, commit, dan skor konsisten.
    typed = base;
    if (finalText) {
      handleTextInput(finalText);
    } else {
      renderTypingSync([tIdx]);
      if (raceState) notifyRaceProgress(false);
    }
    resetTypingInput();
  }


  document.addEventListener("keydown", e => {
    if (e.isComposing || composingInput) return;
    if (e.target && e.target.closest && e.target.closest("#multiplayer-panel, #race-result")) return;

    if (mobileSettingsOpen) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeMobileSettings();
      }
      return;
    }

    if (practiceModeOpen) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closePracticeModePopover({ restoreFocus: true });
      }
      return;
    }

    if (bookOpen) {
      if (e.key === "Escape" && e.target !== collectionSearchEl && e.target !== collectionFilterEl) {
        e.preventDefault();
        closeBook();
      }
      return;
    }

    if (
      e.target === countInputEl ||
      e.target === practiceModeBtnEl ||
      (practiceModePopoverEl && practiceModePopoverEl.contains(e.target))
    ) {
      return;
    }

    if (e.key === "Tab") {
      if (e.shiftKey) return; // Shift+Tab tetap navigasi fokus mundur.
      if (raceState || lobbyLocked) {
        e.preventDefault();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      if (!e.repeat) {
        tabPressed = true;
        start(true);
      }
      return;
    }

    if (tabPressed && e.key === "Enter") {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      if (!e.repeat) {
        start(false);
      }
      return;
    }

    if (finished) {
      if (raceState || lobbyLocked) return;
      if (e.key === "Enter" && !(e.ctrlKey || e.metaKey || e.altKey)) {
        e.preventDefault();
        start(false);
      }
      return;
    }

    // Bila textarea tersembunyi fokus, karakter/delete/Enter diproses satu
    // kali oleh beforeinput/input. Keydown di sini hanya fallback saat fokus
    // berada di body, supaya desktop tidak dobel dan tetap responsif.
    if (
      e.target === inputEl &&
      !e.ctrlKey && !e.metaKey && !e.altKey &&
      (e.key === "Backspace" || e.key === "Enter" || e.key === " " ||
        (e.key.length === 1 && /[a-zA-Z'-]/.test(e.key)))
    ) {
      return;
    }

    if (e.key === "Backspace" && (e.ctrlKey || e.metaKey || e.altKey)) {
      e.preventDefault();
      handleDeleteInput("word");
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.key === "Backspace") {
      e.preventDefault();
      handleDeleteInput("char");
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      commitFromEnter();
      return;
    }

    if (e.key === " " || (e.key.length === 1 && /[a-zA-Z'-]/.test(e.key))) {
      e.preventDefault();
      handleChar(e.key);
    }
  });

  document.addEventListener("keyup", e => {
    if (e.key === "Tab") {
      tabPressed = false;
    }
  });

  window.addEventListener("blur", () => {
    tabPressed = false;
    if (!finished && tokens.length) document.body.classList.add("out-of-focus");
  });
  window.addEventListener("focus", () => {
    document.body.classList.remove("out-of-focus");
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" || document.hidden) {
      flushCollectionState();
    }
  });

  window.addEventListener("pagehide", () => {
    flushCollectionState();
  });

  // Pipeline utama papan ketik virtual dan IME. Implementasi sendiri:
  // beforeinput menjadi gerbang, input memproses mutasi, composition
  // menampilkan preview lalu hasil akhir diproses sekali saat selesai.
  inputEl.addEventListener("beforeinput", e => {
    const type = e.inputType || "";
    if (bookOpen || practiceModeOpen || finished) {
      e.preventDefault();
      return;
    }
    if (
      type === "insertFromPaste" ||
      type === "insertFromDrop" ||
      type === "insertFromYank" ||
      type === "deleteByCut" ||
      type === "deleteByDrag"
    ) {
      // Paste/drop diblokir agar tidak merusak token, skor, atau lomba.
      e.preventDefault();
      return;
    }
    if (type === "insertReplacementText") {
      e.preventDefault();
      replacementCommittedText = e.data || "";
      replacementCommittedAt = Date.now();
      handleTextInput(e.data || "", { replaceCurrent: true });
      resetTypingInput();
      return;
    }
    if (!inputEl.value && !composingInput) {
      if (type === "deleteContentBackward") {
        e.preventDefault();
        handleDeleteInput("char");
        resetTypingInput();
        return;
      }
      if (type === "deleteWordBackward") {
        e.preventDefault();
        handleDeleteInput("word");
        resetTypingInput();
        return;
      }
      if (type === "insertLineBreak" || type === "insertParagraph") {
        e.preventDefault();
        commitFromEnter();
        resetTypingInput();
        return;
      }
    }
    if (
      type &&
      ![
        "insertText",
        "insertCompositionText",
        "insertFromComposition",
        "insertLineBreak",
        "insertParagraph",
        "deleteContentBackward",
        "deleteWordBackward",
        "deleteContentForward",
        "deleteWordForward"
      ].includes(type)
    ) {
      e.preventDefault();
    }
  });

  inputEl.addEventListener("input", e => {
    const type = e.inputType || "";
    const data = typeof e.data === "string" ? e.data : "";

    if (composingInput || type === "insertCompositionText") {
      // Preview ditangani compositionupdate; jangan proses dobel dari input.
      return;
    }

    if (type === "insertFromComposition") {
      const alreadyCommitted =
        data === compositionCommittedText &&
        Date.now() - compositionCommittedAt < 250;
      resetTypingInput();
      if (!alreadyCommitted && data) handleTextInput(data);
      return;
    }

    if (
      type === "insertText" &&
      data &&
      data === compositionCommittedText &&
      Date.now() - compositionCommittedAt < 100
    ) {
      // Sebagian browser mengirim input insertText tepat setelah
      // compositionend untuk teks yang sama.
      resetTypingInput();
      return;
    }

    if (type === "deleteContentBackward") {
      resetTypingInput();
      handleDeleteInput("char");
      return;
    }
    if (type === "deleteWordBackward") {
      resetTypingInput();
      handleDeleteInput("word");
      return;
    }
    if (type === "deleteContentForward" || type === "deleteWordForward") {
      resetTypingInput();
      return;
    }
    if (type === "insertLineBreak" || type === "insertParagraph") {
      resetTypingInput();
      commitFromEnter();
      return;
    }
    if (type === "insertReplacementText") {
      resetTypingInput();
      const alreadyHandled =
        data === replacementCommittedText &&
        Date.now() - replacementCommittedAt < 250;
      if (!alreadyHandled) handleTextInput(data, { replaceCurrent: true });
      return;
    }
    if (type === "insertText") {
      resetTypingInput();
      handleTextInput(data);
      return;
    }

    // Fallback browser lama tanpa inputType/data: bandingkan value dengan
    // sentinel spasi. Value kosong berarti backspace virtual.
    const val = inputEl.value || "";
    resetTypingInput();
    if (!val) {
      handleDeleteInput("char");
    } else if (val.startsWith(" ")) {
      handleTextInput(val.slice(1));
    } else {
      handleTextInput(val);
    }
  });

  inputEl.addEventListener("compositionstart", e => {
    compositionSuppressed = false;
    if (bookOpen || practiceModeOpen || finished) return;
    composingInput = true;
    compositionBaseTyped = typed;
    compositionText = "";
    if (e.data) setCompositionPreview(e.data);
  });

  inputEl.addEventListener("compositionupdate", e => {
    if (compositionSuppressed) return;
    if (!composingInput) {
      composingInput = true;
      compositionBaseTyped = typed;
    }
    setCompositionPreview(e.data || "");
  });

  inputEl.addEventListener("compositionend", e => {
    if (compositionSuppressed) {
      compositionSuppressed = false;
      resetTypingInput();
      return;
    }
    if (!composingInput && !compositionText) {
      // Tetap proses data akhir bila browser tidak mengirim start/update.
      composingInput = true;
      compositionBaseTyped = typed;
    }
    finishComposition(typeof e.data === "string" ? e.data : compositionText);
  });

  for (const eventName of ["paste", "drop", "cut", "copy", "selectstart"]) {
    inputEl.addEventListener(eventName, e => e.preventDefault());
  }
  inputEl.addEventListener("focus", () => {
    if (keyboardBlurTimerId !== null) {
      clearTimeout(keyboardBlurTimerId);
      keyboardBlurTimerId = null;
    }
    resetTypingInput();
    positionHiddenInput(true);
    updateViewportState();
    setTimeout(updateViewportState, 80);
  });
  inputEl.addEventListener("blur", () => {
    if (keyboardBlurTimerId !== null) clearTimeout(keyboardBlurTimerId);
    keyboardBlurTimerId = setTimeout(() => {
      keyboardBlurTimerId = null;
      updateViewportState();
      if (document.activeElement !== inputEl) setKeyboardOpen(false);
    }, 80);
  });

  function getRaceStats() {
    const durationMs = raceState ? Math.max(1, raceState.endsAtLocal - raceState.startAtLocal) : 0;
    const elapsedMs = raceState
      ? Math.min(durationMs, Math.max(0, Date.now() - raceState.startAtLocal))
      : 0;
    const minutes = elapsedMs / 60000;
    let displayScore = correctChars;
    const activeToken = tokens[tIdx];
    if (raceState && !raceState.finished && activeToken && typed.length > 0) {
      displayScore += evaluateChars(activeToken, typed, false).correct;
    }
    return {
      score: correctChars,
      displayScore,
      correctChars,
      totalChars,
      correctWords,
      completedWords: raceCompletedWords,
      accuracy: totalChars > 0 ? correctChars / totalChars : 0,
      wpm: minutes > 0 ? Math.round((correctChars / 5) / minutes) : 0
    };
  }

  function notifyRaceProgress(force) {
    if (!raceState || typeof raceState.onProgress !== "function") return;
    raceState.onProgress(getRaceStats(), Boolean(force));
  }

  function stopRaceTimer() {
    if (raceState && raceState.timerId !== null) {
      clearTimeout(raceState.timerId);
      raceState.timerId = null;
    }
  }

  function finishRace() {
    if (!raceState || raceState.finished) return;
    const currentRace = raceState;
    // Huruf yang sudah diketik pada token terakhir tetap dihitung saat waktu habis.
    const token = tokens[tIdx];
    if (token && typed.length > 0 && tIdx < tokens.length) {
      const result = evaluateChars(token, typed, true);
      correctChars += result.correct;
      totalChars += result.total;
      typedHistory[tIdx] = typed;
      if (!result.ok) wordFailed[token.wordIdx] = true;
      if (token.isWordEnd) {
        raceCompletedWords++;
        if (!wordFailed[token.wordIdx]) correctWords++;
      }
      typed = "";
      tIdx++;
    }
    currentRace.finished = true;
    finished = true;
    cancelTypingRender();
    stopRaceTimer();
    stopTimer();
    cancelCaretMotion();
    if (blinkTimerId !== null) {
      clearTimeout(blinkTimerId);
      blinkTimerId = null;
    }
    caretEl.classList.remove("blink");
    isBlinking = false;
    if (caretVisible) {
      caretEl.style.display = "none";
      caretVisible = false;
    }
    if (lastTimeText !== "0:00") {
      statTimeEl.textContent = "0:00";
      lastTimeText = "0:00";
    }
    document.body.classList.remove("race-active", "keyboard-open");
    keyboardOpen = false;
    updateProgress();
    gameEl.style.display = "none";
    resultEl.style.display = "none";
    const stats = getRaceStats();
    if (typeof currentRace.onFinish === "function") currentRace.onFinish(stats);
  }

  function updateRaceClock(nowMs = Date.now()) {
    if (!raceState || raceState.finished) return;
    let timeText;
    if (nowMs < raceState.startAtLocal) {
      timeText = fmtTime(raceState.endsAtLocal - raceState.startAtLocal);
    } else {
      const remaining = Math.max(0, raceState.endsAtLocal - nowMs);
      // fmtTime memakai floor; tambah 999ms agar tampilan detik lomba
      // sama seperti HUD: 60 sampai tepat sebelum 59, lalu turun sekali.
      timeText = fmtTime(remaining > 0 ? remaining + 999 : 0);
      if (timeText !== lastTimeText) {
        statTimeEl.textContent = timeText;
        lastTimeText = timeText;
      }
      if (remaining <= 0) finishRace();
      return;
    }
    if (timeText !== lastTimeText) {
      statTimeEl.textContent = timeText;
      lastTimeText = timeText;
    }
  }

  function buildRaceQueue(settings, seed, count = 200) {
    const raceLevel = [1, 2, 3].includes(Number(settings && settings.level))
      ? Number(settings.level)
      : level;
    const pool = allWords.filter(w => w.level === raceLevel);
    if (!pool.length) return [];
    const ids = [];
    let cycle = 0;
    while (ids.length < count) {
      const shuffled = seededShuffle(pool, (Number(seed) >>> 0) + cycle * 0x9e3779b9);
      for (const word of shuffled) {
        ids.push(word.id);
        if (ids.length >= count) break;
      }
      cycle++;
    }
    return ids;
  }

  function applySettings(settings, options = {}) {
    if (!settings) return;
    const nextDirection = settings.direction === "en-id" ? "en-id" : "id-en";
    const nextLevel = [1, 2, 3].includes(Number(settings.level)) ? Number(settings.level) : level;
    const nextMode = settings.mode === "tanpa" ? "tanpa" : "dengan";
    const changed = nextDirection !== direction || nextLevel !== level || nextMode !== mode || wordSource !== "bank";
    direction = nextDirection;
    level = nextLevel;
    mode = nextMode;
    wordSource = "bank";
    document.querySelectorAll("#direction-modes button").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.dir === direction);
    });
    syncPracticeModeControls();
    syncLevelControls();
    updateMobileSummary();
    applyLevelFilter();
    if (changed && !raceState && initialStartDone && options.preview !== false) start(false);
  }

  function setLobbyLocked(locked) {
    lobbyLocked = Boolean(locked);
    document.body.classList.toggle("lobby-locked", lobbyLocked);
    const controls = document.querySelectorAll(
      "#btn-practice-mode, #direction-modes button, #level-modes button, #modes button, #word-count-input, #btn-book, #btn-mobile-settings, #btn-mobile-multiplayer, #btn-mobile-repeat, #btn-mobile-new"
    );
    controls.forEach(control => {
      control.disabled = lobbyLocked;
    });
    if (lobbyLocked) {
      closePracticeModePopover();
      closeMobileSettings({ restoreFocus: false });
    }
  }

  function startRace(config) {
    const wordIds = Array.isArray(config && config.wordIds) ? config.wordIds : [];
    const raceQueue = wordIds.map(id => vocabById.get(String(id).toLowerCase())).filter(Boolean);
    if (!raceQueue.length) return false;
    applySettings(config.settings, { preview: false });
    raceState = {
      startAtLocal: Number(config.startAtLocal) || Date.now(),
      endsAtLocal: Number(config.endsAtLocal) || Date.now() + 60000,
      onProgress: config.onProgress,
      onFinish: config.onFinish,
      timerId: null,
      finished: false
    };
    closeMobileSettings({ restoreFocus: false });
    document.body.classList.add("race-active", "is-started");
    start(false, raceQueue, { exactOrder: true, race: true });
    finished = false;
    updateProgress();
    startedAt = raceState.startAtLocal;
    updateRaceClock();
    // Deadline presisi sebagai failsafe bila rAF HUD berhenti (tab tersembunyi).
    // Tampilan detik digerakkan tickRace dari clock HUD yang sama.
    raceState.timerId = setTimeout(
      finishRace,
      Math.max(0, raceState.endsAtLocal - Date.now())
    );
    focusTypingInput();
    notifyRaceProgress(true);
    return true;
  }

  function cancelRace(returnToSolo) {
    document.body.classList.remove("race-active");
    if (raceState) {
      stopRaceTimer();
      raceState = null;
    }
    finished = false;
    if (returnToSolo) {
      start(false);
    } else {
      gameEl.style.display = "none";
      resultEl.style.display = "none";
    }
  }

  function parseCustomWordCount(raw) {
    const trimmed = String(raw ?? "").trim();
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return null;
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return null;
    return Math.min(MAX_WORDS, Math.max(MIN_WORDS, Math.round(num)));
  }

  function syncPracticeModeControls() {
    updateMobileSummary();
    if (practiceModeBtnEl) {
      practiceModeBtnEl.setAttribute("aria-expanded", String(practiceModeOpen));
    }
    if (practiceModePopoverEl) {
      practiceModePopoverEl.hidden = !practiceModeOpen;
      practiceModePopoverEl.querySelectorAll(".practice-mode-option[data-mode]").forEach(btn => {
        const isActive = btn.dataset.mode === mode;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", String(isActive));
      });
      practiceModePopoverEl.querySelectorAll(".practice-mode-option[data-source]").forEach(btn => {
        const isActive = btn.dataset.source === wordSource;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", String(isActive));
      });
    }
  }

  function syncLevelControls() {
    updateMobileSummary();
    if (!levelModesEl) return;
    const disabled = wordSource === "unmemorized";
    levelModesEl.classList.toggle("is-disabled", disabled);
    levelModesEl.setAttribute("aria-disabled", String(disabled));
    levelModesEl.querySelectorAll("button").forEach(btn => {
      const btnLevel = parseInt(btn.dataset.level, 10);
      btn.classList.toggle("active", btnLevel === level);
      btn.disabled = disabled;
      if (disabled) {
        btn.title = "Tidak menyaring saat sumber Belum Hafal aktif (lintas semua tingkat).";
      } else {
        btn.removeAttribute("title");
      }
    });
  }

  function updatePoolNotice() {
    if (!poolNoticeEl) return;
    if (raceState) {
      poolNoticeEl.textContent = "";
      poolNoticeEl.hidden = true;
      sessionCountPartial = false;
      return;
    }
    if (queue.length === 0) {
      poolNoticeEl.textContent = "";
      poolNoticeEl.hidden = true;
      sessionCountPartial = false;
      syncWordCountControls();
      return;
    }
    if (sessionIsRetryMissed) {
      poolNoticeEl.textContent = `Mengulang ${queue.length} kata salah dari sesi sebelumnya.`;
      poolNoticeEl.hidden = false;
      sessionCountPartial = true;
      syncWordCountControls();
      return;
    }
    if (queue.length < total) {
      poolNoticeEl.textContent = sessionSource === "unmemorized"
        ? `Menampilkan ${queue.length} kata belum hafal.`
        : `Menampilkan ${queue.length} kata yang tersedia.`;
      poolNoticeEl.hidden = false;
      sessionCountPartial = true;
      syncWordCountControls();
      return;
    }
    poolNoticeEl.textContent = "";
    poolNoticeEl.hidden = true;
    sessionCountPartial = false;
    syncWordCountControls();
  }

  function setWordSource(nextSource, { startTest = true } = {}) {
    wordSource = nextSource === "unmemorized" ? "unmemorized" : "bank";
    syncPracticeModeControls();
    syncLevelControls();
    applyLevelFilter();
    if (startTest) {
      start(false);
    }
  }

  function openPracticeModePopover() {
    if (!practiceModePopoverEl || !practiceModeBtnEl || bookOpen) return;
    tabPressed = false;
    practiceModeOpen = true;
    syncPracticeModeControls();
  }

  function closePracticeModePopover({ restoreFocus = false } = {}) {
    if (!practiceModeOpen) return;
    practiceModeOpen = false;
    syncPracticeModeControls();
    if (restoreFocus) {
      if (!finished && !bookOpen && !mobileSettingsOpen) {
        focusTypingInput();
      } else if (practiceModeBtnEl && !bookOpen) {
        practiceModeBtnEl.focus();
      }
    }
  }

  function syncWordCountControls() {
    updateMobileSummary();
    document.querySelectorAll("#modes button").forEach(b => {
      const count = parseInt(b.dataset.count, 10);
      const isActive = count === total;
      b.classList.toggle("active", isActive);
      b.classList.toggle("is-partial", isActive && sessionCountPartial);
    });
    if (countInputEl) {
      countInputEl.value = String(total);
    }
  }

  function applyCustomWordCount() {
    if (!countInputEl) return false;
    const parsed = parseCustomWordCount(countInputEl.value);
    if (parsed === null) {
      countInputEl.value = String(total);
      return false;
    }
    total = parsed;
    syncWordCountControls();
    countInputEl.blur();
    start(false);
    focusTypingInput();
    return true;
  }

  el("modes").addEventListener("click", e => {
    const btn = e.target.closest("button");
    if (!btn) return;
    total = parseInt(btn.dataset.count, 10);
    syncWordCountControls();
    btn.blur();
    start(false);
  });

  if (countInputEl) {
    countInputEl.addEventListener("keydown", e => {
      if (e.isComposing) return;
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        applyCustomWordCount();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        countInputEl.value = String(total);
        countInputEl.blur();
        if (!finished && !bookOpen) {
          focusTypingInput();
        }
        return;
      }
      e.stopPropagation();
    });

    countInputEl.addEventListener("blur", () => {
      countInputEl.value = String(total);
    });
  }

  el("direction-modes").addEventListener("click", e => {
    const btn = e.target.closest("button");
    if (!btn) return;
    document.querySelectorAll("#direction-modes button").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    direction = btn.dataset.dir === "en-id" ? "en-id" : "id-en";
    updateMobileSummary();
    btn.blur();
    start(false);
  });

  if (practiceModeBtnEl) {
    practiceModeBtnEl.addEventListener("click", e => {
      e.stopPropagation();
      if (practiceModeOpen) {
        closePracticeModePopover();
      } else {
        openPracticeModePopover();
      }
    });
  }

  if (practiceModePopoverEl) {
    practiceModePopoverEl.addEventListener("click", e => {
      const modeBtn = e.target.closest(".practice-mode-option[data-mode]");
      if (modeBtn) {
        const nextMode = modeBtn.dataset.mode;
        if (nextMode !== "dengan" && nextMode !== "tanpa") return;
        mode = nextMode;
        closePracticeModePopover();
        start(false);
        if (!bookOpen && !finished) {
          focusTypingInput();
        }
        return;
      }
      const sourceBtn = e.target.closest(".practice-mode-option[data-source]");
      if (sourceBtn) {
        const nextSource = sourceBtn.dataset.source;
        if (nextSource !== "bank" && nextSource !== "unmemorized") return;
        closePracticeModePopover();
        setWordSource(nextSource, { startTest: true });
        if (!bookOpen && !finished) {
          focusTypingInput();
        }
      }
    });
  }


  if (mobileSettingsBtnEl) {
    mobileSettingsBtnEl.addEventListener("click", e => {
      e.stopPropagation();
      if (mobileSettingsOpen) closeMobileSettings();
      else openMobileSettings();
    });
  }
  if (closeMobileSettingsBtnEl) {
    closeMobileSettingsBtnEl.addEventListener("click", () => closeMobileSettings());
  }
  if (mobileSettingsBackdropEl) {
    mobileSettingsBackdropEl.addEventListener("click", () => closeMobileSettings());
  }
  if (mobileMultiplayerBtnEl) {
    mobileMultiplayerBtnEl.addEventListener("click", () => {
      closeMobileSettings({ restoreFocus: false });
      const multiplayerBtn = el("btn-multiplayer");
      if (multiplayerBtn && typeof multiplayerBtn.click === "function") multiplayerBtn.click();
    });
  }
  if (mobileRepeatBtnEl) {
    mobileRepeatBtnEl.addEventListener("click", e => {
      e.currentTarget.blur();
      start(true);
    });
  }
  if (mobileNewBtnEl) {
    mobileNewBtnEl.addEventListener("click", e => {
      e.currentTarget.blur();
      start(false);
    });
  }
  placeSettingsControls();
  updateMobileSummary();
  updateViewportState();
  if (mobileLayoutQuery && typeof mobileLayoutQuery.addEventListener === "function") {
    mobileLayoutQuery.addEventListener("change", () => {
      placeSettingsControls();
      updateViewportState();
      handleResize();
    });
  }
  if (typeof window !== "undefined" && window.visualViewport &&
      typeof window.visualViewport.addEventListener === "function") {
    window.visualViewport.addEventListener("resize", updateViewportState);
    window.visualViewport.addEventListener("scroll", updateViewportState);
  }

  syncPracticeModeControls();
  syncLevelControls();
  syncWordCountControls();

  levelModesEl.addEventListener("click", e => {
    const btn = e.target.closest("button");
    if (!btn || wordSource === "unmemorized" || btn.disabled) return;
    level = parseInt(btn.dataset.level, 10) || 1;
    syncLevelControls();
    btn.blur();
    applyLevelFilter();
    start(false);
  });

  el("focus-warning").addEventListener("click", () => {
    document.body.classList.remove("out-of-focus");
    focusTypingInput();
  });

  wordsEl.addEventListener("click", e => {
    const switchBtn = e.target.closest('[data-action="switch-to-bank"]');
    if (!switchBtn) return;
    switchBtn.blur();
    setWordSource("bank", { startTest: true });
  });

  el("btn-repeat").addEventListener("click", e => {
    e.currentTarget.blur();
    start(true);
  });

  if (retryMissedBtnEl) {
    retryMissedBtnEl.addEventListener("click", e => {
      e.currentTarget.blur();
      if (!missed.length) return;
      start(false, [...missed]);
    });
  }

  el("btn-next").addEventListener("click", e => {
    e.currentTarget.blur();
    start(false);
  });

  if (practiceUnmemorizedBtnEl) {
    practiceUnmemorizedBtnEl.addEventListener("click", () => {
      const unmemorizedCount = getUnmemorizedCollectionWords().length;
      if (unmemorizedCount === 0) return;
      closeBook({ skipAutoStart: true });
      setWordSource("unmemorized", { startTest: true });
    });
  }

  bookBtnEl.addEventListener("click", e => {
    e.stopPropagation();
    if (bookOpen) {
      closeBook();
    } else {
      openBook();
    }
  });

  closeBookBtnEl.addEventListener("click", () => {
    closeBook();
  });

  collectionBackdropEl.addEventListener("click", () => {
    closeBook();
  });

  collectionFilterEl.addEventListener("change", () => {
    collectionFilter = collectionFilterEl.value || "all";
    renderCollectionBook();
  });

  collectionStatusFilterEl.addEventListener("click", e => {
    const btn = e.target.closest("button");
    if (!btn) return;
    collectionStatusFilter = btn.dataset.status || "all";
    collectionStatusFilterEl.querySelectorAll("button").forEach(b => {
      const isActive = b === btn;
      b.classList.toggle("active", isActive);
      b.setAttribute("aria-pressed", String(isActive));
    });
    renderCollectionBook();
  });

  collectionSearchEl.addEventListener("input", () => {
    collectionSearchQuery = collectionSearchEl.value;
    renderCollectionBook();
  });

  collectionListEl.addEventListener("change", e => {
    const checkbox = e.target.closest(".collection-checkbox");
    if (!checkbox) return;
    const wordId = checkbox.dataset.wordId;
    if (!wordId) return;
    setWordMemorized(wordId, checkbox.checked);
    const itemEl = checkbox.closest(".collection-item");
    if (itemEl) {
      itemEl.classList.toggle("is-memorized", checkbox.checked);
    }
    updateCollectionSummary();
  });

  document.addEventListener("click", e => {
    if (bookOpen || mobileSettingsOpen) return;
    if (
      e.target.closest("#btn-practice-mode") ||
      e.target.closest("#practice-mode-popover")
    ) return;
    if (practiceModeOpen) {
      closePracticeModePopover();
    }
    if (
      e.target.closest("#btn-book") ||
      e.target.closest("#collection-panel") ||
      e.target.closest("#word-count-input") ||
      e.target.closest("#btn-multiplayer") ||
      e.target.closest("#multiplayer-panel") ||
      e.target.closest("#btn-mobile-settings") ||
      e.target.closest("#mobile-settings-sheet") ||
      e.target.closest(".mobile-actions") ||
      e.target.closest("#result") ||
      e.target.closest("#race-result")
    ) return;
    focusTypingInput();
  });

  let resizeRafId = null;

  function handleResize() {
    resizeTimerId = null;
    placeSettingsControls();
    updateViewportState();
    if (!finished && tokens[tIdx]) {
      // Lewati relayout bila lebar kontainer dan lebar huruf tidak
      // berubah (mis. resize vertikal saja di desktop).
      const nextWidth = wrapperEl.clientWidth || wordsEl.clientWidth;
      const nextChWidth = measureCharWidth(wordsEl);
      if (
        nextWidth === layoutContainerWidth &&
        Math.abs(nextChWidth - cachedChWidth) <= FONT_WIDTH_DELTA_THRESHOLD
      ) {
        return;
      }
      cancelTypingRender();
      renderWord(tIdx);
      layoutLines(nextChWidth);
      updateCaretAndScroll(true);
      positionHiddenInput(true);
    }
  }

  window.addEventListener("resize", () => {
    // Desktop: leading rAF agar layout mengikuti drag jendela, plus
    // trailing debounce untuk keadaan akhir. Mobile tetap debounce saja
    // (keyboard virtual memicu resize beruntun).
    const isMobile = mobileLayoutQuery && mobileLayoutQuery.matches;
    if (!isMobile && resizeRafId === null &&
        typeof requestAnimationFrame === "function") {
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = null;
        handleResize();
      });
    }
    if (resizeTimerId !== null) clearTimeout(resizeTimerId);
    resizeTimerId = setTimeout(handleResize, RESIZE_DEBOUNCE_MS);
  });

  function readStorageList(key) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const seen = new Set();
      const list = [];
      for (const item of parsed) {
        if (typeof item !== "string") continue;
        const normalized = item.toLowerCase();
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        list.push(normalized);
      }
      return list;
    } catch {
      return [];
    }
  }

  function writeStorageList(key, list) {
    try {
      window.localStorage.setItem(key, JSON.stringify(list));
    } catch {
      // Abaikan kegagalan penyimpanan (misalnya mode privat atau kuota penuh).
    }
  }

  function loadCollectionState() {
    const storedCollection = readStorageList(STORAGE_COLLECTION_KEY);
    const storedMemorized = readStorageList(STORAGE_MEMORIZED_KEY);

    collectionIds = storedCollection.filter(id => vocabById.has(id));
    collectionSet = new Set(collectionIds);

    memorizedSet = new Set(storedMemorized.filter(id => vocabById.has(id)));
    collectionDirty = false;
    updateCollectionSummary();
  }

  function saveCollectionIds() {
    writeStorageList(STORAGE_COLLECTION_KEY, collectionIds);
  }

  function saveMemorizedIds() {
    writeStorageList(STORAGE_MEMORIZED_KEY, [...memorizedSet]);
  }

  function flushCollectionState() {
    if (!collectionDirty) return;
    collectionDirty = false;
    saveCollectionIds();
    updateCollectionSummary();
  }

  function recordCompletedWord(wordId) {
    if (!wordId || collectionSet.has(wordId)) return;
    collectionSet.add(wordId);
    collectionIds.push(wordId);
    collectionDirty = true;
  }

  function setWordMemorized(wordId, memorized) {
    if (!wordId) return;
    if (memorized) {
      memorizedSet.add(wordId);
    } else {
      memorizedSet.delete(wordId);
    }
    saveMemorizedIds();
    applyLevelFilter();
  }

  function updateCollectionSummary() {
    const totalCount = collectionIds.length;
    let memorizedCount = 0;
    let unmemorizedCount = 0;
    for (const id of collectionIds) {
      if (memorizedSet.has(id)) {
        memorizedCount++;
      } else if (vocabById.has(id)) {
        unmemorizedCount++;
      }
    }
    const percent = totalCount > 0 ? Math.round((memorizedCount / totalCount) * 100) : 0;
    collectionTotalEl.textContent = String(totalCount);
    collectionMemorizedEl.textContent = String(memorizedCount);
    if (collectionPercentEl) {
      collectionPercentEl.textContent = `${percent}%`;
    }
    if (collectionProgressEl) {
      collectionProgressEl.setAttribute("aria-valuenow", String(percent));
    }
    if (collectionProgressFillEl) {
      collectionProgressFillEl.style.width = `${percent}%`;
    }
    if (practiceUnmemorizedBtnEl) {
      practiceUnmemorizedBtnEl.textContent = `Latih Belum Hafal (${unmemorizedCount})`;
      practiceUnmemorizedBtnEl.disabled = unmemorizedCount === 0;
    }
    if (collectionUnmemorizedNoteEl) {
      if (unmemorizedCount === 0) {
        collectionUnmemorizedNoteEl.textContent = totalCount === 0
          ? "Belum ada kata di koleksi."
          : "Semua kata koleksi sudah hafal.";
        collectionUnmemorizedNoteEl.hidden = false;
      } else {
        collectionUnmemorizedNoteEl.textContent = "";
        collectionUnmemorizedNoteEl.hidden = true;
      }
    }
    bookTriggerCountEl.textContent = String(totalCount);
  }

  function createCollectionRow(word) {
    const isMemorized = memorizedSet.has(word.id);
    const li = document.createElement("li");
    li.className = isMemorized ? "collection-item is-memorized" : "collection-item";
    li.dataset.wordId = word.id;

    const checkLabel = document.createElement("label");
    checkLabel.className = "collection-check";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "collection-checkbox";
    checkbox.dataset.wordId = word.id;
    checkbox.checked = isMemorized;
    checkbox.setAttribute("aria-label", `Tandai kata ${word.id} sudah hafal`);

    const checkmark = document.createElement("span");
    checkmark.className = "collection-checkmark";
    checkmark.setAttribute("aria-hidden", "true");

    checkLabel.appendChild(checkbox);
    checkLabel.appendChild(checkmark);

    const idSpan = document.createElement("span");
    idSpan.className = "collection-id";
    idSpan.textContent = word.id;

    const enSpan = document.createElement("span");
    enSpan.className = "collection-en";
    enSpan.textContent = word.en[0] || "";

    const levelSpan = document.createElement("span");
    levelSpan.className = `collection-level level-${word.level}`;
    levelSpan.textContent = LEVEL_LABELS[word.level] || "Dasar";

    li.appendChild(checkLabel);
    li.appendChild(idSpan);
    li.appendChild(enSpan);
    li.appendChild(levelSpan);
    return li;
  }

  function filterAndSortCollection(ids, wordMap, memorized, levelFilter, statusFilter, searchQuery) {
    const q = String(searchQuery || "").trim().toLowerCase();
    const unmemorized = [];
    const memorizedList = [];

    for (let i = ids.length - 1; i >= 0; i--) {
      const word = wordMap.get(ids[i]);
      if (!word) continue;
      if (levelFilter !== "all" && String(word.level) !== levelFilter) continue;

      const isMemorized = memorized.has(word.id);
      if (statusFilter === "unmemorized" && isMemorized) continue;
      if (statusFilter === "memorized" && !isMemorized) continue;

      if (q) {
        const matchId = word.id.toLowerCase().includes(q);
        const matchEn = Array.isArray(word.en) && word.en.some(entry => entry.toLowerCase().includes(q));
        if (!matchId && !matchEn) continue;
      }

      if (isMemorized) {
        memorizedList.push(word);
      } else {
        unmemorized.push(word);
      }
    }

    return [...unmemorized, ...memorizedList];
  }

  function getCollectionEmptyMessage(totalCount, levelFilter, statusFilter, searchQuery) {
    if (totalCount === 0) {
      return "Belum ada kosakata yang diselesaikan. Selesaikan kata pada sesi tes untuk mencatatnya ke dalam buku koleksi.";
    }

    const trimmed = String(searchQuery || "").trim();
    const hasLevelFilter = levelFilter !== "all";
    const hasStatusFilter = statusFilter !== "all";

    if (trimmed) {
      if (hasLevelFilter || hasStatusFilter) {
        return `Tidak ada kosakata yang cocok dengan pencarian "${trimmed}" dan saringan yang dipilih.`;
      }
      return `Tidak ada kosakata yang cocok dengan pencarian "${trimmed}".`;
    }

    if (statusFilter === "unmemorized") {
      return hasLevelFilter
        ? "Semua kosakata pada tingkat ini sudah ditandai hafal."
        : "Semua kosakata dalam buku koleksi sudah ditandai hafal.";
    }

    if (statusFilter === "memorized") {
      return hasLevelFilter
        ? "Belum ada kosakata yang ditandai hafal pada tingkat ini."
        : "Belum ada kosakata yang ditandai hafal dalam buku koleksi.";
    }

    return "Belum ada kosakata pada tingkat ini di dalam buku koleksi.";
  }

  function renderCollectionBook() {
    updateCollectionSummary();
    const visibleWords = filterAndSortCollection(
      collectionIds,
      vocabById,
      memorizedSet,
      collectionFilter,
      collectionStatusFilter,
      collectionSearchQuery
    );

    collectionListEl.textContent = "";
    if (visibleWords.length === 0) {
      collectionEmptyEl.textContent = getCollectionEmptyMessage(
        collectionIds.length,
        collectionFilter,
        collectionStatusFilter,
        collectionSearchQuery
      );
      collectionEmptyEl.hidden = false;
      collectionListHeadEl.hidden = true;
      return;
    }

    collectionEmptyEl.hidden = true;
    collectionListHeadEl.hidden = false;
    const frag = document.createDocumentFragment();
    for (const word of visibleWords) {
      frag.appendChild(createCollectionRow(word));
    }
    collectionListEl.appendChild(frag);
  }

  function openBook() {
    closeMobileSettings({ restoreFocus: false });
    closePracticeModePopover();
    flushCollectionState();
    tabPressed = false;
    bookOpen = true;
    collectionBackdropEl.hidden = false;
    collectionPanelEl.hidden = false;
    bookBtnEl.setAttribute("aria-expanded", "true");
    renderCollectionBook();
    closeBookBtnEl.focus();
  }

  function closeBook({ skipAutoStart = false } = {}) {
    if (!bookOpen) return;
    bookOpen = false;
    collectionBackdropEl.hidden = true;
    collectionPanelEl.hidden = true;
    bookBtnEl.setAttribute("aria-expanded", "false");
    if (skipAutoStart) return;
    if (queue.length === 0 && !finished && words.length > 0) {
      start(false);
    } else if (!finished) {
      focusTypingInput();
    } else {
      bookBtnEl.focus();
    }
  }

  function getUnmemorizedCollectionWords() {
    const result = [];
    for (const id of collectionIds) {
      if (memorizedSet.has(id)) continue;
      const word = vocabById.get(id);
      if (word) result.push(word);
    }
    return result;
  }

  function applyLevelFilter() {
    if (wordSource === "unmemorized") {
      words = getUnmemorizedCollectionWords();
      return;
    }
    words = allWords.filter(w => w.level === level && !memorizedSet.has(w.id));
  }

  function getFontGateSpec() {
    const rawSize = wordsEl && typeof getComputedStyle === "function"
      ? parseFloat(getComputedStyle(wordsEl).fontSize)
      : NaN;
    const fontSize = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 24;
    return `${fontSize}px "Roboto Mono"`;
  }

  function waitForFontGate(timeoutMs = FONT_GATE_TIMEOUT_MS) {
    if (!document.fonts || typeof document.fonts.load !== "function") {
      return null;
    }
    return new Promise(resolve => {
      let settled = false;
      let timerId = null;
      const done = () => {
        if (settled) return;
        settled = true;
        if (timerId !== null) clearTimeout(timerId);
        resolve();
      };
      timerId = setTimeout(done, timeoutMs);
      try {
        Promise.resolve(document.fonts.load(getFontGateSpec())).then(done, done);
      } catch {
        done();
      }
    });
  }

  function relayoutForFontChange() {
    if (finished || !tokens[tIdx] || !wordMeta.length) return false;
    const nextChWidth = measureCharWidth(wordsEl);
    if (Math.abs(nextChWidth - cachedChWidth) <= FONT_WIDTH_DELTA_THRESHOLD) {
      return false;
    }
    // Font dapat selesai setelah sesi/lomba dimulai. State ketikan tidak
    // disentuh: flush render tertunda, sinkronkan token aktif (termasuk
    // huruf ekstra), lalu hitung ulang cache posisi dengan lebar baru.
    // Ini satu probe rect saat font berubah, bukan rect per ketukan.
    flushRender();
    renderWord(tIdx);
    layoutLines(nextChWidth);
    fontRelayoutCount++;
    updateCaretAndScroll(true);
    return true;
  }

  const fontGatePromise = waitForFontGate(FONT_GATE_TIMEOUT_MS);

  function loadVocab(data) {
    allWords = data.map(w => ({
      id: w.id.toLowerCase(),
      pos: w.pos,
      en: w.en.map(s => s.toLowerCase()),
      idAlt: Array.isArray(w.idAlt) ? w.idAlt.map(s => s.toLowerCase()) : [],
      level: Number(w.level) || 1
    }));
    vocabById = new Map(allWords.map(w => [w.id, w]));
    enToIds = new Map();
    for (const w of allWords) {
      for (const eng of w.en) {
        let list = enToIds.get(eng);
        if (!list) {
          list = [];
          enToIds.set(eng, list);
        }
        if (!list.some(m => m.id === w.id)) {
          list.push(w);
        }
      }
    }
    loadCollectionState();
    applyLevelFilter();
    syncPracticeModeControls();
    syncLevelControls();
    if (fontGatePromise) {
      fontGatePromise.then(() => {
        if (!initialStartDone) {
          start(false);
        }
      });
    } else {
      start(false);
    }
  }

  if (Array.isArray(window.VOCAB)) {
    loadVocab(window.VOCAB);
  } else {
    fetch("data/vocab.json")
      .then(r => r.json())
      .then(loadVocab);
  }

  if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === "function") {
    document.fonts.ready.then(relayoutForFontChange);
  }
  if (document.fonts && typeof document.fonts.addEventListener === "function") {
    document.fonts.addEventListener("loadingdone", relayoutForFontChange);
  }

  if (typeof window !== "undefined") {
    window.KosFlyApp = {
      getSoloSettings: () => ({ direction, level, mode, durationSec: 60 }),
      applySettings,
      setLobbyLocked,
      buildRaceQueue,
      startRace,
      cancelRace,
      tickRace: updateRaceClock,
      getRaceStats,
      isRaceActive: () => Boolean(raceState)
    };
  }

  // Ekspor pembantu untuk pengujian otomatis dan simulasi DOM.
  if (typeof window !== "undefined") {
    window.__TYPETRANSLATE__ = {
      buildTokens,
      bestMatchingTarget,
      shouldInsertSpace,
      evaluateChars,
      filterAndSortCollection,
      getCollectionEmptyMessage,
      fmtTime,
      flushRender,
      setCaretMode,
      getState: () => ({
        direction,
        mode,
        wordSource,
        sessionSource,
        sessionIsRetryMissed,
        sessionCountPartial,
        level,
        total,
        wordsCount: words.length,
        allWordsCount: allWords.length,
        unmemorizedCount: getUnmemorizedCollectionWords().length,
        poolNoticeText: poolNoticeEl ? poolNoticeEl.textContent : "",
        poolNoticeHidden: poolNoticeEl ? poolNoticeEl.hidden : true,
        tIdx,
        typed,
        finished,
        correctWords,
        correctChars,
        totalChars,
        missedIds: missed.map(w => w.id),
        startedAt,
        activeLine,
        scrollY: currentScrollY,
        scrollVisualY,
        scrollTargetY,
        scrollAnimActive,
        caretX: lastCaretX,
        caretY: lastCaretY,
        caretMode,
        caretAnimX,
        caretAnimY,
        caretTargetX,
        caretTargetY,
        caretLagPx: Math.hypot(caretTargetX - caretAnimX, caretTargetY - caretAnimY),
        composingInput,
        compositionText,
        caretLeft: `${lastCaretX}px`,
        caretTop: `${lastCaretY}px`,
        cachedChWidth,
        fontRelayoutCount,
        lineCount: lineGroups.length,
        totalLineCount: lineGroups.length,
        mountedLineCount: mountedLineEls.size,
        windowStartLine,
        windowEndLine,
        mountedWordCount: wordEls.filter(Boolean).length,
        mountedWordIndices: wordEls.flatMap((el, idx) => el ? [idx] : []),
        tokenLineIdx: [...wordLineIdx],
        maxTypedLength: tokens[tIdx] ? maxTypedLengthFor(tIdx) : 0,
        maxDisplayChars: tokens[tIdx] ? maxDisplayCharsFor(tIdx) : 0,
        activeWordLeft: wordMeta[tIdx] ? wordMeta[tIdx].wordLeft : 0,
        layoutContainerWidth,
        queueLength: queue.length,
        tokensLength: tokens.length,
        queue: queue.map(w => ({ id: w.id, en: [...w.en], level: w.level })),
        tokens: tokens.map(t => ({ kind: t.kind, show: t.show, target: t.target, answers: [...t.answers] })),
        collectionIds: [...collectionIds],
        memorizedIds: [...memorizedSet],
        collectionFilter,
        collectionStatusFilter,
        collectionSearchQuery,
        bookOpen,
        mobileSettingsOpen,
        keyboardOpen,
        progressText: statProgressEl ? statProgressEl.textContent : "",
        mobileSummaryMain: mobileSettingsSummaryMainEl ? mobileSettingsSummaryMainEl.textContent : "",
        mobileSummarySub: mobileSettingsSummarySubEl ? mobileSettingsSummarySubEl.textContent : "",
        lobbyLocked,
        raceActive: Boolean(raceState),
        raceFinished: Boolean(raceState && raceState.finished),
        raceStats: raceState ? getRaceStats() : null
      })
    };
  }
})();
