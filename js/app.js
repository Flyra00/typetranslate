(() => {
  "use strict";

  const MIN_WORDS = 5;
  const MAX_WORDS = 200;
  const MAX_EXTRA = 12;
  const FONT_GATE_TIMEOUT_MS = 200;
  const FONT_WIDTH_DELTA_THRESHOLD = 0.05;
  const RESIZE_DEBOUNCE_MS = 100;
  const STORAGE_COLLECTION_KEY = "typetranslate.collection";
  const STORAGE_MEMORIZED_KEY = "typetranslate.memorized";
  const LEVEL_LABELS = { 1: "Dasar", 2: "Menengah", 3: "Akademik" };
  const PRACTICE_MODE_LABELS = { vocab: "Kosakata" };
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
  const promptLabelEl = el("prompt-label");
  const hintSynEl = el("hint-synonym");
  const gameEl = el("game");
  const resultEl = el("result");
  const resTimeEl = el("res-time");
  const resWpmEl = el("res-wpm");
  const resAccEl = el("res-acc");
  const resCorrectEl = el("res-correct");
  const missedEl = el("missed");
  const bookBtnEl = el("btn-book");
  const practiceModeBtnEl = el("btn-practice-mode");
  const practiceModeLabelEl = el("practice-mode-label");
  const practiceModePopoverEl = el("practice-mode-popover");
  const hintToggleEl = el("btn-hint-toggle");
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
  let practiceMode = "vocab";
  let practiceModeOpen = false;
  let mode = "tanpa";
  let level = 1;
  let collectionIds = [];
  let collectionSet = new Set();
  let memorizedSet = new Set();
  let collectionDirty = false;
  let collectionFilter = "all";
  let collectionStatusFilter = "all";
  let collectionSearchQuery = "";
  let bookOpen = false;
  let queue = [];
  let tokens = [];
  let typedHistory = [];
  let wordEls = [];
  let wordMeta = [];
  let lineEls = [];
  let lineTops = [];
  let wordLineIdx = [];
  let tIdx = 0;
  let typed = "";
  let wordFailed = [];
  let startedAt = null;
  let timerId = null;
  let blinkTimerId = null;
  let resizeTimerId = null;
  let initialStartDone = false;
  let isBlinking = false;
  let correctWords = 0;
  let correctChars = 0;
  let totalChars = 0;
  let missed = [];
  let finished = false;
  let tabPressed = false;
  let activeLine = -1;
  let currentScrollY = -1;
  let lastWrittenCaretX = NaN;
  let lastWrittenCaretY = NaN;
  let lastWrittenScrollY = NaN;
  let lastCaretX = 0;
  let lastCaretY = 0;
  let caretWidth = 2;
  let caretHeight = 28.8;
  let cachedChWidth = 14.4;
  let cachedLetterTop = 18;
  let cachedLetterHeight = 30;
  let caretVisible = false;

  let caretJumpRaf1 = null;
  let caretJumpRaf2 = null;
  let stageRestoreRaf1 = null;
  let stageRestoreRaf2 = null;

  let lastTimeText = "";

  function shuffle(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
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
    const { lettersEl, letterSpans, letterStates } = meta;
    lettersEl.textContent = "";
    letterSpans.length = 0;
    letterStates.length = 0;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      const fullCls = ch === " " ? `${clsName} is-space` : clsName;
      const span = document.createElement("span");
      span.className = fullCls;
      span.textContent = ch;
      letterSpans.push(span);
      letterStates.push(fullCls);
      frag.appendChild(span);
    }
    lettersEl.appendChild(frag);
  }

  function syncWordWidthAndShift(idx) {
    const meta = wordMeta[idx];
    const token = tokens[idx];
    if (!meta || !token) return;
    let diffCount = 0;
    if (mode === "dengan") {
      diffCount = meta.letterSpans.length - token.show.length;
    } else if (meta.view === "tanpa-typed") {
      const reservedChars = meta.reservedChars || token.show.length;
      diffCount = Math.max(0, meta.letterSpans.length - reservedChars);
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

    const { wordEl, clueEl, lettersEl, letterSpans, letterStates } = meta;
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
      const extraCount = Math.min(Math.max(0, wordTyped.length - target.length), MAX_EXTRA);
      const desiredLen = target.length + extraCount;

      while (letterSpans.length > desiredLen) {
        const removed = letterSpans.pop();
        if (removed) removed.remove();
        letterStates.pop();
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
          if (prevTyped[i] !== ch) {
            letterSpans[i].textContent = ch;
          }
          if (letterStates[i] !== fullCls) {
            letterSpans[i].className = fullCls;
            letterStates[i] = fullCls;
          }
        } else {
          const span = createLetterSpan(ch, "letter bad extra");
          letterSpans.push(span);
          letterStates.push(fullCls);
          lettersEl.appendChild(span);
        }
      }

      meta.renderedTyped = wordTyped;

      const hasError = isDone && wordTyped !== target;
      if (meta.hasError !== hasError) {
        wordEl.classList.toggle("has-error", hasError);
        meta.hasError = hasError;
      }
      if (isDone) {
        syncWordWidthAndShift(idx);
      }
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
      lettersEl.textContent = "";
      letterSpans.length = 0;
      letterStates.length = 0;
      meta.view = "tanpa-typed";
      meta.renderedTyped = "";
      meta.renderedTarget = "";
    }

    const target = bestMatchingTarget(token, wordTyped);
    const desiredLen = Math.min(wordTyped.length, target.length + MAX_EXTRA);

    while (letterSpans.length > desiredLen) {
      const removed = letterSpans.pop();
      if (removed) removed.remove();
      letterStates.pop();
    }

    const prevTyped = meta.renderedTyped;
    const targetChanged = target !== meta.renderedTarget;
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
        if (prevTyped[i] !== ch) {
          letterSpans[i].textContent = ch;
        }
        if (letterStates[i] !== fullCls) {
          letterSpans[i].className = fullCls;
          letterStates[i] = fullCls;
        }
      } else {
        const span = createLetterSpan(ch, cls);
        letterSpans.push(span);
        letterStates.push(fullCls);
        lettersEl.appendChild(span);
      }
    }

    meta.renderedTyped = wordTyped;
    meta.renderedTarget = target;

    const ok = token.answers.includes(wordTyped);
    const hasError = isDone && !ok;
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

  function layoutLines() {
    if (!wordEls.length) {
      lineEls = [];
      wordLineIdx = [];
      return;
    }

    wordsEl.textContent = "";

    const tempLine = document.createElement("div");
    tempLine.className = "line";
    tempLine.style.flexWrap = "wrap";
    for (const w of wordEls) {
      tempLine.appendChild(w);
    }
    wordsEl.appendChild(tempLine);

    const containerWidth = wrapperEl.clientWidth || wordsEl.clientWidth;
    const wordsStyle = getComputedStyle(wordsEl);
    const lineStyle = getComputedStyle(tempLine);
    const fontSize = parseFloat(wordsStyle.fontSize) || 24;
    const wordGapPx = parseFloat(lineStyle.columnGap) || fontSize * 0.5;

    const chWidth = measureCharWidth(tempLine, fontSize);
    cachedChWidth = chWidth;

    for (let i = 0; i < wordEls.length; i++) {
      const token = tokens[i];
      const meta = wordMeta[i];
      const w = wordEls[i];
      if (mode === "dengan") {
        if (meta) meta.reservedChars = token.show.length;
        if (w.style.minWidth) w.style.minWidth = "";
      } else {
        const reservedChars = getReservedChars(token);
        if (meta) meta.reservedChars = reservedChars;
        w.style.minWidth = `${reservedChars * chWidth}px`;
      }
    }

    const groups = [];
    let currentGroup = [];
    let currentWidth = 0;

    if (containerWidth > 0) {
      const maxLineWidth = Math.max(chWidth * 10, containerWidth - chWidth * 2.5);
      for (let i = 0; i < wordEls.length; i++) {
        const w = wordEls[i];
        const meta = wordMeta[i];
        const reservedChars = (meta && meta.reservedChars) || tokens[i].show.length;
        const measuredWidth = w.getBoundingClientRect().width || reservedChars * chWidth;
        const safeWidth = measuredWidth;

        const nextWidth = currentGroup.length === 0
          ? safeWidth
          : currentWidth + wordGapPx + safeWidth;

        if (currentGroup.length > 0 && nextWidth > maxLineWidth) {
          groups.push(currentGroup);
          currentGroup = [i];
          currentWidth = safeWidth;
        } else {
          currentGroup.push(i);
          currentWidth = nextWidth;
        }
      }
      if (currentGroup.length > 0) groups.push(currentGroup);
    } else {
      let charCount = 0;
      for (let i = 0; i < tokens.length; i++) {
        const meta = wordMeta[i];
        const tokenLen = mode === "dengan"
          ? tokens[i].show.length
          : ((meta && meta.reservedChars) || tokens[i].show.length);
        if (currentGroup.length > 0 && charCount + 1 + tokenLen > 48) {
          groups.push(currentGroup);
          currentGroup = [i];
          charCount = tokenLen;
        } else {
          currentGroup.push(i);
          charCount += (currentGroup.length > 1 ? 1 : 0) + tokenLen;
        }
      }
      if (currentGroup.length > 0) groups.push(currentGroup);
    }

    wordsEl.textContent = "";
    lineEls = [];
    wordLineIdx = new Array(wordEls.length).fill(0);

    const frag = document.createDocumentFragment();
    groups.forEach((indices, lIdx) => {
      const lineEl = document.createElement("div");
      lineEl.className = "line";
      for (const wordIdx of indices) {
        wordLineIdx[wordIdx] = lIdx;
        lineEl.appendChild(wordEls[wordIdx]);
      }
      lineEls.push(lineEl);
      frag.appendChild(lineEl);
    });
    wordsEl.appendChild(frag);

    const wordsRect = wordsEl.getBoundingClientRect();
    const firstLineRect = lineEls[0] ? lineEls[0].getBoundingClientRect() : null;
    const hasLayout = Boolean(firstLineRect && firstLineRect.height > 0);
    lineTops = hasLayout
      ? lineEls.map(l => l.getBoundingClientRect().top - wordsRect.top)
      : lineEls.map(l => l.offsetTop);

    const rowGapPx = parseFloat(wordsStyle.rowGap) || 10;
    if (lineTops.length >= 2) {
      const lineStep = lineTops[1] - lineTops[0];
      if (lineStep > 0) {
        wrapperEl.style.height = `${Math.round(lineStep * 3 - rowGapPx)}px`;
      }
    } else if (firstLineRect && firstLineRect.height > 0) {
      wrapperEl.style.height = `${Math.round(firstLineRect.height * 3 + rowGapPx * 2)}px`;
    }

    // Ukur dan cache posisi kata serta huruf sekali saat layout agar pengetikan bebas reflow.
    const caretRect = caretEl.getBoundingClientRect();
    caretWidth = (caretRect && caretRect.width > 0) ? caretRect.width : (caretEl.offsetWidth || 2);
    caretHeight = (caretRect && caretRect.height > 0) ? caretRect.height : (caretEl.offsetHeight || (fontSize * 1.2));
    const clueSpacePx = parseFloat(wordsStyle.getPropertyValue("--clue-space")) || 18;
    const letterLineHeightPx = parseFloat(wordsStyle.getPropertyValue("--letter-line-height")) || 30;
    const sampleMeta = wordMeta[0];
    const sampleSpan = sampleMeta && sampleMeta.letterSpans[0];
    if (hasLayout && sampleSpan) {
      const w0Rect = sampleMeta.wordEl.getBoundingClientRect();
      const s0Rect = sampleSpan.getBoundingClientRect();
      cachedLetterTop = s0Rect.top - w0Rect.top;
      cachedLetterHeight = s0Rect.height || letterLineHeightPx;
    } else {
      cachedLetterTop = clueSpacePx;
      cachedLetterHeight = letterLineHeightPx;
    }

    for (let i = 0; i < wordMeta.length; i++) {
      const meta = wordMeta[i];
      const wEl = meta.wordEl;
      const reservedChars = meta.reservedChars || tokens[i].show.length;
      const defaultBaseWidth = reservedChars * chWidth;
      let diffCount = 0;
      if (mode === "dengan") {
        diffCount = meta.letterSpans.length - tokens[i].show.length;
      } else if (meta.view === "tanpa-typed") {
        diffCount = Math.max(0, meta.letterSpans.length - reservedChars);
      }
      if (hasLayout) {
        const wRect = wEl.getBoundingClientRect();
        meta.wordLeft = wRect.left - wordsRect.left;
        meta.wordTop = wRect.top - wordsRect.top;
        meta.currentWidth = wRect.width || Math.max(defaultBaseWidth, meta.letterSpans.length * chWidth);
        meta.baseWidth = meta.currentWidth - diffCount * chWidth;
        meta.letterLefts = meta.letterSpans.map(s => s.getBoundingClientRect().left - wRect.left);
        meta.letterRights = meta.letterSpans.map(s => s.getBoundingClientRect().right - wRect.left);
      } else {
        meta.wordLeft = wEl.offsetLeft;
        meta.wordTop = wEl.offsetTop;
        meta.currentWidth = wEl.offsetWidth || Math.max(defaultBaseWidth, meta.letterSpans.length * chWidth);
        meta.baseWidth = meta.currentWidth - diffCount * chWidth;
        meta.letterLefts = meta.letterSpans.map((_, j) => j * chWidth);
        meta.letterRights = meta.letterSpans.map((_, j) => (j + 1) * chWidth);
      }
    }
  }

  function renderAllWords() {
    wordEls = [];
    wordMeta = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const wordEl = document.createElement("div");
      wordEl.className = "word";
      wordEl.dataset.idx = String(i);
      wordEl.dataset.kind = token.kind;

      const clueEl = document.createElement("span");
      clueEl.className = "word-clue";

      const lettersEl = document.createElement("span");
      lettersEl.className = "word-letters";

      wordEl.appendChild(clueEl);
      wordEl.appendChild(lettersEl);
      wordEls.push(wordEl);
      wordMeta.push({
        wordEl,
        clueEl,
        lettersEl,
        letterSpans: [],
        letterStates: [],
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
      });
      renderWord(i);
    }

    layoutLines();
  }

  function pauseBlink() {
    if (isBlinking) {
      caretEl.classList.remove("blink");
      isBlinking = false;
    }
    if (blinkTimerId !== null) clearTimeout(blinkTimerId);
    blinkTimerId = setTimeout(() => {
      if (!finished) {
        caretEl.classList.add("blink");
        isBlinking = true;
      }
    }, 520);
  }

  function prefersReducedMotion() {
    return Boolean(reducedMotionQuery && reducedMotionQuery.matches);
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function cancelCaretJumpRestore() {
    if (caretJumpRaf1 !== null) {
      cancelAnimationFrame(caretJumpRaf1);
      caretJumpRaf1 = null;
    }
    if (caretJumpRaf2 !== null) {
      cancelAnimationFrame(caretJumpRaf2);
      caretJumpRaf2 = null;
    }
  }

  function scheduleCaretJumpRestore() {
    cancelCaretJumpRestore();
    if (typeof requestAnimationFrame !== "function") {
      caretEl.classList.remove("is-jumping");
      return;
    }
    caretJumpRaf1 = requestAnimationFrame(() => {
      caretJumpRaf1 = null;
      caretJumpRaf2 = requestAnimationFrame(() => {
        caretJumpRaf2 = null;
        caretEl.classList.remove("is-jumping");
      });
    });
  }

  function cancelStageTransitionRestore() {
    if (stageRestoreRaf1 !== null) {
      cancelAnimationFrame(stageRestoreRaf1);
      stageRestoreRaf1 = null;
    }
    if (stageRestoreRaf2 !== null) {
      cancelAnimationFrame(stageRestoreRaf2);
      stageRestoreRaf2 = null;
    }
  }

  function scheduleStageTransitionRestore() {
    cancelStageTransitionRestore();
    if (typeof requestAnimationFrame !== "function") {
      wordsStageEl.classList.remove("no-transition");
      return;
    }
    stageRestoreRaf1 = requestAnimationFrame(() => {
      stageRestoreRaf1 = null;
      stageRestoreRaf2 = requestAnimationFrame(() => {
        stageRestoreRaf2 = null;
        wordsStageEl.classList.remove("no-transition");
      });
    });
  }

  function cancelCaretMotion() {
    cancelCaretJumpRestore();
    cancelStageTransitionRestore();
  }

  function updateCaretAndScroll(instant = false) {
    const meta = wordMeta[tIdx];
    const token = tokens[tIdx];
    if (!meta || !token || finished) {
      cancelCaretMotion();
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

    // Hitung posisi caret sepenuhnya dari cache layout tanpa membaca offsetLeft/offsetTop.
    const caretHalfW = caretWidth / 2;
    let relX = 0;
    if (mode === "dengan") {
      if (typed.length < meta.letterLefts.length) {
        relX = meta.letterLefts[typed.length];
      } else {
        const baseEnd = meta.letterRights.length > 0
          ? meta.letterRights[meta.letterRights.length - 1]
          : token.show.length * cachedChWidth;
        const extraCount = Math.min(Math.max(0, typed.length - token.show.length), MAX_EXTRA);
        relX = baseEnd + extraCount * cachedChWidth;
      }
    } else if (typed.length === 0) {
      relX = meta.letterLefts.length > 0 ? meta.letterLefts[0] : 0;
    } else {
      const target = meta.renderedTyped === typed
        ? meta.renderedTarget
        : bestMatchingTarget(token, typed);
      const displayedLen = Math.min(typed.length, target.length + MAX_EXTRA);
      relX = displayedLen * cachedChWidth;
    }

    const rawX = meta.wordLeft + relX;
    const rawY = meta.wordTop + cachedLetterTop + (cachedLetterHeight - caretHeight) / 2;
    const caretWordX = round2(rawX - caretHalfW);
    const caretWordY = round2(rawY);
    const scrollPx = round2(nextScrollY);

    const reduced = prefersReducedMotion();
    const snapAll = instant || reduced;
    const lineChanged = !snapAll && activeLine !== -1 && nextActiveLine !== activeLine;

    if (snapAll) {
      cancelCaretMotion();
      wordsStageEl.classList.add("no-transition");
      caretEl.classList.add("is-jumping");
      if (!reduced) {
        scheduleStageTransitionRestore();
        scheduleCaretJumpRestore();
      }
    } else {
      if (scrollPx !== lastWrittenScrollY) {
        cancelStageTransitionRestore();
        wordsStageEl.classList.remove("no-transition");
      }

      if (lineChanged) {
        caretEl.classList.add("is-jumping");
        scheduleCaretJumpRestore();
      } else if (caretJumpRaf1 === null && caretJumpRaf2 === null) {
        caretEl.classList.remove("is-jumping");
      }
    }

    if (scrollPx !== lastWrittenScrollY) {
      lastWrittenScrollY = scrollPx;
      wordsStageEl.style.transform = `translate3d(0, ${-scrollPx}px, 0)`;
    }

    if (caretWordX !== lastWrittenCaretX || caretWordY !== lastWrittenCaretY) {
      lastWrittenCaretX = caretWordX;
      lastWrittenCaretY = caretWordY;
      caretEl.style.transform = `translate3d(${caretWordX}px, ${caretWordY}px, 0)`;
    }

    currentScrollY = nextScrollY;
    if (nextActiveLine !== activeLine || instant) {
      activeLine = nextActiveLine;
      wordsEl.dataset.line = String(activeLine);
    }

    lastCaretX = caretWordX;
    lastCaretY = caretWordY;
  }

  function renderTypingSync(wordIndices) {
    if (wordIndices) {
      for (let i = 0; i < wordIndices.length; i++) {
        renderWord(wordIndices[i]);
      }
    }
    updateCaretAndScroll(false);
  }

  function flushRender() {}

  function ensureTimer() {
    if (startedAt !== null) return;
    startedAt = Date.now();
    timerId = setInterval(() => {
      const timeText = fmtTime(Date.now() - startedAt);
      if (timeText !== lastTimeText) {
        statTimeEl.textContent = timeText;
        lastTimeText = timeText;
      }
    }, 200);
  }

  function stopTimer() {
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function finish() {
    finished = true;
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
    resAccEl.textContent = totalChars > 0 ? `${Math.round((correctChars / totalChars) * 100)}%` : "0%";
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

    if (!result.ok) {
      wordFailed[t.wordIdx] = true;
    }

    if (t.isWordEnd) {
      const completedWord = queue[t.wordIdx];
      if (completedWord) {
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

    if (tIdx >= tokens.length) {
      renderWord(prevIdx);
      finish();
    } else {
      pauseBlink();
      renderTypingSync([prevIdx, tIdx]);
    }
  }

  function start(reuseQueue = false) {
    initialStartDone = true;
    if (resizeTimerId !== null) {
      clearTimeout(resizeTimerId);
      resizeTimerId = null;
    }
    flushCollectionState();
    if (!words.length) {
      cancelCaretMotion();
      stopTimer();
      queue = [];
      tokens = [];
      typedHistory = [];
      wordFailed = [];
      wordEls = [];
      wordMeta = [];
      lineEls = [];
      lineTops = [];
      wordLineIdx = [];
      tIdx = 0;
      typed = "";
      startedAt = null;
      finished = false;
      lastTimeText = "0:00";
      statTimeEl.textContent = "0:00";
      gameEl.style.display = "block";
      resultEl.style.display = "none";
      inputEl.value = "";
      updatePromptLabel();
      if (caretVisible) {
        caretEl.style.display = "none";
        caretVisible = false;
      }
      currentScrollY = 0;
      lastWrittenScrollY = 0;
      wordsStageEl.classList.add("no-transition");
      wordsStageEl.style.transform = "translate3d(0, 0, 0)";
      const levelName = LEVEL_LABELS[level] || "";
      wordsEl.innerHTML = `<div class="pool-empty">Semua kosakata pada tingkat ${escapeHtml(levelName)} telah ditandai hafal. Lepas centang di Buku Koleksi untuk memunculkannya kembali.</div>`;
      return;
    }
    cancelCaretMotion();
    if (!reuseQueue || queue.length === 0) {
      queue = shuffle(words).slice(0, Math.min(total, words.length));
    }

    tokens = buildTokens(queue, mode, direction);
    typedHistory = new Array(tokens.length).fill("");
    wordFailed = new Array(queue.length).fill(false);
    tIdx = 0;
    typed = "";
    startedAt = null;
    correctWords = 0;
    correctChars = 0;
    totalChars = 0;
    missed = [];
    finished = false;
    activeLine = -1;
    currentScrollY = -1;
    lastWrittenCaretX = NaN;
    lastWrittenCaretY = NaN;
    lastWrittenScrollY = NaN;
    lastCaretX = 0;
    lastCaretY = 0;

    stopTimer();
    lastTimeText = "0:00";
    statTimeEl.textContent = "0:00";
    gameEl.style.display = "block";
    resultEl.style.display = "none";
    inputEl.value = "";

    updatePromptLabel();
    renderAllWords();
    updateCaretAndScroll(true);
    caretEl.classList.add("blink");
    isBlinking = true;
    inputEl.focus({ preventScroll: true });
  }

  function handleChar(ch) {
    if (finished || !tokens[tIdx]) return;
    if (ch === " ") {
      if (typed.length === 0) return;
      ensureTimer();
      pauseBlink();
      if (shouldInsertSpace(tokens[tIdx], typed)) {
        typed += " ";
        renderTypingSync([tIdx]);
      } else {
        commitToken();
      }
      return;
    }

    if (/[a-zA-Z'-]/.test(ch)) {
      ensureTimer();
      pauseBlink();
      typed += ch.toLowerCase();
      renderTypingSync([tIdx]);
    }
  }

  document.addEventListener("keydown", e => {
    if (e.isComposing) return;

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
      if (e.key === "Enter" && !(e.ctrlKey || e.metaKey || e.altKey)) {
        e.preventDefault();
        start(false);
      }
      return;
    }

    if (e.key === "Backspace" && (e.ctrlKey || e.metaKey || e.altKey)) {
      e.preventDefault();
      if (typed.length > 0) {
        typed = "";
        pauseBlink();
        renderTypingSync([tIdx]);
      }
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.key === "Backspace") {
      e.preventDefault();
      if (typed.length > 0) {
        typed = typed.slice(0, -1);
        pauseBlink();
        renderTypingSync([tIdx]);
      }
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      if (typed.length === 0) return;
      ensureTimer();
      commitToken();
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
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" || document.hidden) {
      flushCollectionState();
    }
  });

  window.addEventListener("pagehide", () => {
    flushCollectionState();
  });

  // Fallback untuk papan ketik virtual pada perangkat seluler.
  inputEl.addEventListener("input", () => {
    const val = inputEl.value;
    inputEl.value = "";
    if (!val || finished || bookOpen || practiceModeOpen) return;
    for (const ch of val) {
      if (finished || bookOpen || practiceModeOpen) break;
      handleChar(ch);
    }
  });

  function parseCustomWordCount(raw) {
    const trimmed = String(raw ?? "").trim();
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return null;
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return null;
    return Math.min(MAX_WORDS, Math.max(MIN_WORDS, Math.round(num)));
  }

  function syncPracticeModeControls() {
    const label = PRACTICE_MODE_LABELS[practiceMode] || "Kosakata";
    if (practiceModeLabelEl) {
      practiceModeLabelEl.textContent = label;
    }
    if (practiceModeBtnEl) {
      practiceModeBtnEl.setAttribute("aria-label", `Mode latihan: ${label}`);
      practiceModeBtnEl.setAttribute("aria-expanded", String(practiceModeOpen));
    }
    if (practiceModePopoverEl) {
      practiceModePopoverEl.hidden = !practiceModeOpen;
      practiceModePopoverEl.querySelectorAll(".practice-mode-option").forEach(btn => {
        const isActive = btn.dataset.practiceMode === practiceMode;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", String(isActive));
      });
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
      if (!finished && !bookOpen) {
        inputEl.focus({ preventScroll: true });
      } else if (practiceModeBtnEl && !bookOpen) {
        practiceModeBtnEl.focus();
      }
    }
  }

  function syncHintToggle() {
    if (!hintToggleEl) return;
    const isWithTranslation = mode === "dengan";
    hintToggleEl.classList.toggle("active", isWithTranslation);
    hintToggleEl.setAttribute("aria-pressed", String(isWithTranslation));
  }

  function syncWordCountControls() {
    document.querySelectorAll("#modes button").forEach(b => {
      const count = parseInt(b.dataset.count, 10);
      b.classList.toggle("active", count === total);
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
    inputEl.focus({ preventScroll: true });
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
          inputEl.focus({ preventScroll: true });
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
      const btn = e.target.closest(".practice-mode-option");
      if (!btn) return;
      const nextMode = btn.dataset.practiceMode;
      if (nextMode && Object.prototype.hasOwnProperty.call(PRACTICE_MODE_LABELS, nextMode)) {
        practiceMode = nextMode;
      }
      closePracticeModePopover({ restoreFocus: true });
    });
  }

  if (hintToggleEl) {
    hintToggleEl.addEventListener("click", () => {
      mode = mode === "dengan" ? "tanpa" : "dengan";
      syncHintToggle();
      hintToggleEl.blur();
      start(false);
    });
  }

  syncPracticeModeControls();
  syncHintToggle();
  syncWordCountControls();

  el("level-modes").addEventListener("click", e => {
    const btn = e.target.closest("button");
    if (!btn) return;
    document.querySelectorAll("#level-modes button").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    level = parseInt(btn.dataset.level, 10) || 1;
    btn.blur();
    applyLevelFilter();
    start(false);
  });

  el("btn-repeat").addEventListener("click", e => {
    e.currentTarget.blur();
    start(true);
  });

  el("btn-next").addEventListener("click", e => {
    e.currentTarget.blur();
    start(false);
  });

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
    if (bookOpen) return;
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
      e.target.closest("#word-count-input")
    ) return;
    inputEl.focus({ preventScroll: true });
  });

  function handleResize() {
    resizeTimerId = null;
    if (!finished && tokens[tIdx]) {
      layoutLines();
      updateCaretAndScroll(true);
    }
  }

  window.addEventListener("resize", () => {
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
    for (const id of collectionIds) {
      if (memorizedSet.has(id)) memorizedCount++;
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

  function closeBook() {
    if (!bookOpen) return;
    bookOpen = false;
    collectionBackdropEl.hidden = true;
    collectionPanelEl.hidden = true;
    bookBtnEl.setAttribute("aria-expanded", "false");
    if (queue.length === 0 && !finished && words.length > 0) {
      start(false);
    } else if (!finished) {
      inputEl.focus({ preventScroll: true });
    } else {
      bookBtnEl.focus();
    }
  }

  function applyLevelFilter() {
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

  function hasSessionStarted() {
    return startedAt !== null || tIdx > 0 || typed.length > 0;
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
    document.fonts.ready.then(() => {
      if (finished || !tokens[tIdx] || hasSessionStarted()) return;
      const nextChWidth = measureCharWidth(lineEls[0] || wordsEl);
      if (Math.abs(nextChWidth - cachedChWidth) <= FONT_WIDTH_DELTA_THRESHOLD) return;
      layoutLines();
      updateCaretAndScroll(true);
    });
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
      getState: () => ({
        direction,
        practiceMode,
        mode,
        level,
        total,
        wordsCount: words.length,
        allWordsCount: allWords.length,
        tIdx,
        typed,
        finished,
        correctWords,
        correctChars,
        totalChars,
        startedAt,
        activeLine,
        scrollY: currentScrollY,
        caretX: lastCaretX,
        caretY: lastCaretY,
        caretLeft: `${lastCaretX}px`,
        caretTop: `${lastCaretY}px`,
        lineCount: lineEls.length,
        queueLength: queue.length,
        tokensLength: tokens.length,
        queue: queue.map(w => ({ id: w.id, en: [...w.en], level: w.level })),
        tokens: tokens.map(t => ({ kind: t.kind, show: t.show, target: t.target, answers: [...t.answers] })),
        collectionIds: [...collectionIds],
        memorizedIds: [...memorizedSet],
        collectionFilter,
        collectionStatusFilter,
        collectionSearchQuery,
        bookOpen
      })
    };
  }
})();
