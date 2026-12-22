// KosFly — Main Bareng 1 lawan 1 (PeerJS / WebRTC, P2P).
// Host adalah wasit: host menentukan pengaturan, seed, urutan kata, waktu
// mulai, dan hasil akhir. Tamu tidak pernah menentukan hasil sendiri.
//
// Pesan (JSON lewat DataConnection reliable):
//   tamu -> host : hello {name} | ready {ready} | ping {t0}
//                  | progress {matchId, stats} | final {matchId, stats} | leave {}
//   host -> tamu : welcome {name, settings, hostReady, guestReady}
//                  | state {settings, hostReady, guestReady, phase}
//                  | pong {t0, hostTime}
//                  | race-start {matchId, seed, wordIds, settings,
//                                startAtHost, endsAtHost, durationMs}
//                  | progress {matchId, stats} | result {...} | leave {}
//                  | error {message}
//
// Room memakai peer id "kosfly-XXXXXX". Kode 6 karakter tanpa 0/O/1/I/L.
(function (global) {
  "use strict";

  var PREFIX = "kosfly-";
  var CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  var JOIN_TIMEOUT_MS = 12000;
  var CONN_TIMEOUT_MS = 10000;
  var PROGRESS_THROTTLE_MS = 250;
  var RESULT_GRACE_MS = 2500;
  var COUNTDOWN_MS = 3600;

  var JOIN_STAGE1_MSG = "Tidak dapat terhubung ke server PeerJS. Periksa internet, lalu coba lagi.";
  var JOIN_STAGE2_MSG = "Tidak dapat terhubung langsung ke host. Pastikan host masih membuka tab KosFly dan belum berpindah aplikasi, lalu coba lagi.";

  function peerOptions() {
    // Objek baru setiap Peer: RTCPeerConnection boleh memutasi config.
    // TURN bawaan PeerJS ditulis eksplisit karena config menggantikan
    // iceServers bawaan; tanpa ini TURN hilang diam-diam (pelajaran
    // Anime Fighter, 27 November 2026).
    return {
      debug: 0,
      config: {
        iceServers: [
          { urls: "stun:stun.l.google.com:19302" },
          { urls: "stun:stun1.l.google.com:19302" },
          {
            urls: ["turn:eu-0.turn.peerjs.com:3478", "turn:us-0.turn.peerjs.com:3478"],
            username: "peerjs",
            credential: "peerjsp"
          }
        ]
      }
    };
  }

  function cleanName(name, fallback) {
    var value = String(name || "").replace(/\s+/g, " ").trim().slice(0, 24);
    return value || fallback;
  }

  function cleanCode(code) {
    return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
  }

  function sanitizeSettings(input, fallback) {
    var base = fallback || {};
    var value = input || {};
    var duration = Number(value.durationSec);
    if ([30, 60, 90].indexOf(duration) === -1) duration = Number(base.durationSec) || 60;
    var level = Number(value.level);
    if ([1, 2, 3].indexOf(level) === -1) level = Number(base.level) || 1;
    return {
      direction: value.direction === "en-id" || value.direction === "id-en"
        ? value.direction
        : (base.direction === "en-id" ? "en-id" : "id-en"),
      level: level,
      mode: value.mode === "tanpa" || value.mode === "dengan"
        ? value.mode
        : (base.mode === "tanpa" ? "tanpa" : "dengan"),
      durationSec: duration
    };
  }

  function sanitizeStats(input) {
    var value = input || {};
    function num(key) {
      var n = Number(value[key]);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    }
    var correctChars = num("correctChars");
    var totalChars = Math.max(correctChars, num("totalChars"));
    var displayScore = Math.max(
      correctChars,
      Math.min(num("displayScore") || correctChars, correctChars + 64)
    );
    return {
      score: correctChars,
      displayScore: displayScore,
      correctChars: correctChars,
      totalChars: totalChars,
      correctWords: num("correctWords"),
      completedWords: num("completedWords"),
      accuracy: totalChars > 0 ? correctChars / totalChars : 0,
      wpm: Math.max(0, Math.round(Number(value.wpm) || 0))
    };
  }

  function createProgressAnimator(options) {
    var opts = options || {};
    var ownTauMs = Number(opts.ownTauMs) > 0 ? Number(opts.ownTauMs) : 55;
    var opponentTauMs = Number(opts.opponentTauMs) > 0 ? Number(opts.opponentTauMs) : 150;
    if (Number(opts.tauMs) > 0) {
      ownTauMs = Number(opts.tauMs);
      opponentTauMs = Number(opts.tauMs);
    }
    var reducedMotion = Boolean(opts.reducedMotion);
    var ownTarget = 0;
    var opponentTarget = 0;
    var ownVisual = 0;
    var opponentVisual = 0;
    var lastTs = null;

    function scaleForDuration(durationSec) {
      if (Number(opts.scaleChars) > 0) return Number(opts.scaleChars);
      var seconds = Number(durationSec);
      if (!Number.isFinite(seconds) || seconds <= 0) seconds = 60;
      // K adalah konstanta skala, bukan garis finis: 30 dtk -> 40,
      // 60 dtk -> 75, 90 dtk -> 110 huruf.
      return Math.min(110, Math.max(40, seconds * 1.25));
    }

    var scaleChars = scaleForDuration(opts.durationSec);

    function ratio(score) {
      var value = Math.max(0, Number(score) || 0);
      // Skala absolut asimtotik: ratio = skor / (skor + K).
      // Monoton untuk tiap pemain, pemimpin selalu lebih panjang, bar
      // tidak mundur karena skor lawan, dan tidak pernah mencapai 1
      // pada skor berhingga. Penyebut visual (skorVisual + K) ikut
      // terinterpolasi karena skorVisual diinterpolasi.
      return value / (value + scaleChars);
    }

    function state() {
      return {
        ownScore: ownVisual,
        opponentScore: opponentVisual,
        ownTarget: ownTarget,
        opponentTarget: opponentTarget,
        scaleChars: scaleChars,
        denominator: scaleChars,
        ownDenominator: ownVisual + scaleChars,
        opponentDenominator: opponentVisual + scaleChars,
        ownRatio: ratio(ownVisual),
        opponentRatio: ratio(opponentVisual)
      };
    }

    function snapToTargets() {
      ownVisual = ownTarget;
      opponentVisual = opponentTarget;
      return state();
    }

    function isSettled() {
      return Math.abs(ownTarget - ownVisual) < 0.001 &&
        Math.abs(opponentTarget - opponentVisual) < 0.001;
    }

    return {
      reset: function (ownScore, opponentScore, durationSec) {
        if (durationSec !== undefined) scaleChars = scaleForDuration(durationSec);
        ownTarget = Math.max(0, Number(ownScore) || 0);
        opponentTarget = Math.max(0, Number(opponentScore) || 0);
        ownVisual = ownTarget;
        opponentVisual = opponentTarget;
        lastTs = null;
        return state();
      },
      setDuration: function (durationSec) {
        scaleChars = scaleForDuration(durationSec);
        return state();
      },
      setTargets: function (ownScore, opponentScore) {
        ownTarget = Math.max(0, Number(ownScore) || 0);
        opponentTarget = Math.max(0, Number(opponentScore) || 0);
        if (reducedMotion) snapToTargets();
        return state();
      },
      snapToTargets: snapToTargets,
      isSettled: isSettled,
      frame: function (ts) {
        var now = Number(ts);
        if (!Number.isFinite(now)) now = Date.now();
        if (reducedMotion) {
          lastTs = now;
          return snapToTargets();
        }
        if (lastTs === null) {
          lastTs = now;
          return state();
        }
        var dt = Math.min(100, Math.max(0, now - lastTs));
        lastTs = now;
        if (dt > 0) {
          var ownAlpha = 1 - Math.exp(-dt / ownTauMs);
          var opponentAlpha = 1 - Math.exp(-dt / opponentTauMs);
          ownVisual += (ownTarget - ownVisual) * ownAlpha;
          opponentVisual += (opponentTarget - opponentVisual) * opponentAlpha;
          if (Math.abs(ownTarget - ownVisual) < 0.001) ownVisual = ownTarget;
          if (Math.abs(opponentTarget - opponentVisual) < 0.001) {
            opponentVisual = opponentTarget;
          }
        }
        return state();
      },
      getState: state
    };
  }

  function createHudScheduler(options) {
    var opts = options || {};
    var nowFn = typeof opts.now === "function" ? opts.now : function () { return Date.now(); };
    var rafFn = typeof opts.requestAnimationFrame === "function"
      ? opts.requestAnimationFrame
      : (typeof requestAnimationFrame === "function" ? requestAnimationFrame : null);
    var cancelRafFn = typeof opts.cancelAnimationFrame === "function"
      ? opts.cancelAnimationFrame
      : (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : null);
    var setTimer = typeof opts.setTimeout === "function" ? opts.setTimeout : setTimeout;
    var clearTimer = typeof opts.clearTimeout === "function" ? opts.clearTimeout : clearTimeout;
    var onFrame = typeof opts.onFrame === "function" ? opts.onFrame : function () {};
    var getTimes = typeof opts.getTimes === "function" ? opts.getTimes : function () { return {}; };
    var isBarSettled = typeof opts.isBarSettled === "function"
      ? opts.isBarSettled
      : function () { return true; };
    var defaultGraceMs = Number(opts.graceMs) >= 0 ? Number(opts.graceMs) : RESULT_GRACE_MS;

    var active = false;
    var rafId = null;
    var timerId = null;
    var frameCount = 0;
    var rafCount = 0;
    var timeoutCount = 0;

    function times() {
      var value = getTimes() || {};
      return {
        startsAt: Number(value.startsAt) || 0,
        endsAt: Number(value.endsAt) || 0,
        graceMs: Number(value.graceMs) >= 0 ? Number(value.graceMs) : defaultGraceMs
      };
    }

    function stopAt() {
      var t = times();
      return t.endsAt > 0 ? t.endsAt + t.graceMs : Infinity;
    }

    function nextBoundary(nowMs) {
      var t = times();
      if (!t.endsAt) return nowMs + 1000;
      if (nowMs < t.startsAt) {
        var countdownSeconds = Math.ceil((t.startsAt - nowMs) / 1000);
        return t.startsAt - Math.max(0, countdownSeconds - 1) * 1000;
      }
      if (nowMs < t.endsAt) {
        var remainingSeconds = Math.ceil((t.endsAt - nowMs) / 1000);
        return t.endsAt - Math.max(0, remainingSeconds - 1) * 1000;
      }
      return t.endsAt + t.graceMs;
    }

    function cancelPending() {
      if (rafId !== null && cancelRafFn) cancelRafFn(rafId);
      if (timerId !== null) clearTimer(timerId);
      rafId = null;
      timerId = null;
    }

    function stop() {
      active = false;
      cancelPending();
    }

    function runFrame() {
      rafId = null;
      timerId = null;
      if (!active) return;
      var nowMs = nowFn();
      if (nowMs >= stopAt()) {
        stop();
        return;
      }
      frameCount++;
      onFrame(nowMs);
      schedule();
    }

    function requestFrame() {
      if (rafFn) {
        rafCount++;
        rafId = rafFn(runFrame);
      } else {
        timeoutCount++;
        timerId = setTimer(runFrame, 16);
      }
    }

    function schedule() {
      if (!active || rafId !== null || timerId !== null) return;
      var nowMs = nowFn();
      if (nowMs >= stopAt()) {
        stop();
        return;
      }
      if (!isBarSettled()) {
        requestFrame();
        return;
      }
      var delay = Math.max(0, nextBoundary(nowMs) - nowMs);
      timeoutCount++;
      timerId = setTimer(runFrame, delay);
    }

    return {
      start: function () {
        stop();
        active = true;
        schedule();
        return active;
      },
      wake: function (force) {
        if (!active) return false;
        var nowMs = nowFn();
        if (nowMs >= stopAt()) {
          stop();
          return false;
        }
        if (rafId !== null) return true;
        if (timerId !== null) {
          if (!force && isBarSettled()) return true;
          clearTimer(timerId);
          timerId = null;
        }
        requestFrame();
        return true;
      },
      stop: stop,
      isRunning: function () { return active; },
      getState: function () {
        return {
          active: active,
          rafPending: rafId !== null,
          timerPending: timerId !== null,
          frameCount: frameCount,
          rafCount: rafCount,
          timeoutCount: timeoutCount
        };
      }
    };
  }

  function compareStats(hostStats, guestStats) {
    if (hostStats.score !== guestStats.score) return hostStats.score > guestStats.score ? "host" : "guest";
    if (Math.abs(hostStats.accuracy - guestStats.accuracy) > 0.000001) {
      return hostStats.accuracy > guestStats.accuracy ? "host" : "guest";
    }
    return "draw";
  }

  function createOnline(options) {
    var opts = options || {};
    var now = typeof opts.now === "function" ? opts.now : function () { return Date.now(); };
    var setTimer = typeof opts.setTimeout === "function" ? opts.setTimeout : setTimeout;
    var clearTimer = typeof opts.clearTimeout === "function" ? opts.clearTimeout : clearTimeout;
    var joinTimeoutMs = Number(opts.joinTimeoutMs) || JOIN_TIMEOUT_MS;
    var connTimeoutMs = Number(opts.connTimeoutMs) || CONN_TIMEOUT_MS;
    var countdownMs = Number(opts.countdownMs) || COUNTDOWN_MS;
    var resultGraceMs = Number(opts.resultGraceMs) || RESULT_GRACE_MS;
    var progressThrottleMs = Number(opts.progressThrottleMs) || PROGRESS_THROTTLE_MS;

    var online = {
      peer: null,
      conn: null,
      isHost: false,
      connected: false,
      reconnecting: false,
      roomCode: "",
      myName: "",
      opponentName: "",
      settings: sanitizeSettings(opts.settings),
      phase: "idle", // idle | waiting | joining | lobby | racing | result
      myReady: false,
      opponentReady: false,
      matchId: "",
      clockOffsetMs: 0, // hostTime - localTime (tamu); host selalu 0
      onEvent: typeof opts.onEvent === "function" ? opts.onEvent : null
    };

    var joinTimer = null;
    var connTimer = null;
    var reconnectTimer = null;
    var resultTimer = null;
    var progressTimer = null;
    var lastProgressSentAt = 0;
    var pendingProgress = null;
    var hostFinal = null;
    var guestFinal = null;
    var lastGuestProgress = null;
    var lastHostProgress = null;
    var currentRace = null;
    var iceDiag = null;

    function emit(event) {
      if (typeof online.onEvent === "function") {
        try { online.onEvent(event); } catch (e) { /* handler UI tidak boleh mematikan koneksi */ }
      }
    }

    function makeCode() {
      var code = "";
      for (var i = 0; i < 6; i++) {
        code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
      }
      return code;
    }

    function makePeer(id) {
      if (typeof opts.peerFactory === "function") return opts.peerFactory(id, peerOptions());
      var PeerCtor = opts.PeerCtor || global.Peer;
      if (typeof PeerCtor !== "function") return null;
      return id ? new PeerCtor(id, peerOptions()) : new PeerCtor(peerOptions());
    }

    function peerReady() {
      return typeof opts.peerFactory === "function" ||
        typeof (opts.PeerCtor || global.Peer) === "function";
    }

    function clearJoinTimers() {
      if (joinTimer !== null) clearTimer(joinTimer);
      if (connTimer !== null) clearTimer(connTimer);
      joinTimer = null;
      connTimer = null;
    }

    function resetIceDiag() {
      iceDiag = { attached: false, ice: "none", gathering: "new", host: 0, srflx: 0, relay: 0, error: 0 };
    }

    function iceSummary() {
      if (!iceDiag || !iceDiag.attached) return "";
      var text = " [ICE:" + iceDiag.ice + " g:" + iceDiag.gathering +
        " h:" + iceDiag.host + " s:" + iceDiag.srflx + " r:" + iceDiag.relay;
      if (iceDiag.error) text += " err:" + iceDiag.error;
      return text + "]";
    }

    function attachIceDiag(conn) {
      resetIceDiag();
      try {
        var pc = conn && conn.peerConnection;
        if (!pc || typeof pc.addEventListener !== "function") return;
        var diag = iceDiag;
        diag.attached = true;
        pc.addEventListener("icecandidate", function (event) {
          if (!event.candidate) return;
          var candidate = event.candidate.candidate || "";
          if (candidate.indexOf("typ host") !== -1) diag.host++;
          else if (candidate.indexOf("typ srflx") !== -1) diag.srflx++;
          else if (candidate.indexOf("typ relay") !== -1) diag.relay++;
        });
        pc.addEventListener("icecandidateerror", function (event) {
          if (event.errorCode) diag.error = event.errorCode;
        });
        pc.addEventListener("iceconnectionstatechange", function () {
          diag.ice = pc.iceConnectionState || diag.ice;
        });
        pc.addEventListener("icegatheringstatechange", function () {
          diag.gathering = pc.iceGatheringState || diag.gathering;
        });
        diag.ice = pc.iceConnectionState || "new";
        diag.gathering = pc.iceGatheringState || "new";
      } catch (e) { /* diagnostik tidak boleh mengganggu koneksi */ }
    }

    function send(message) {
      if (!online.conn || !online.connected) return false;
      try {
        online.conn.send(JSON.stringify(message));
        return true;
      } catch (e) {
        return false;
      }
    }

    function statePayload() {
      return {
        t: "state",
        settings: online.settings,
        hostReady: online.isHost ? online.myReady : online.opponentReady,
        guestReady: online.isHost ? online.opponentReady : online.myReady,
        phase: online.phase
      };
    }

    function emitState() {
      emit({
        type: "state",
        settings: online.settings,
        myReady: online.myReady,
        opponentReady: online.opponentReady,
        phase: online.phase,
        roomCode: online.roomCode,
        myName: online.myName,
        opponentName: online.opponentName,
        isHost: online.isHost,
        connected: online.connected
      });
    }

    function broadcastState() {
      if (online.isHost) send(statePayload());
      emitState();
    }

    function resetMatchState() {
      online.matchId = "";
      currentRace = null;
      hostFinal = null;
      guestFinal = null;
      lastGuestProgress = null;
      lastHostProgress = null;
      pendingProgress = null;
      lastProgressSentAt = 0;
      if (resultTimer !== null) clearTimer(resultTimer);
      if (progressTimer !== null) clearTimer(progressTimer);
      resultTimer = null;
      progressTimer = null;
    }

    function resetReady() {
      online.myReady = false;
      online.opponentReady = false;
    }

    function destroyTransport() {
      clearJoinTimers();
      if (reconnectTimer !== null) clearTimer(reconnectTimer);
      reconnectTimer = null;
      online.reconnecting = false;
      var conn = online.conn;
      var peer = online.peer;
      online.conn = null;
      online.peer = null;
      online.connected = false;
      try { if (conn) conn.close(); } catch (e) {}
      try { if (peer) peer.destroy(); } catch (e) {}
      iceDiag = null;
    }

    function failJoinTimeout(peer, message) {
      if (online.peer !== peer || online.connected) return;
      var code = online.roomCode;
      var name = online.myName;
      var diag = iceSummary();
      destroyTransport();
      online.roomCode = code;
      online.myName = name;
      online.phase = "idle";
      emit({ type: "error", message: message + diag, canRetry: true, roomCode: code });
      emitState();
    }

    function tryReconnect() {
      var peer = online.peer;
      if (!peer || peer.destroyed || !peer.disconnected || online.reconnecting) return;
      online.reconnecting = true;
      emit({ type: "peer-disconnected", roomCode: online.roomCode });
      reconnectTimer = setTimer(function () {
        online.reconnecting = false;
        if (online.peer && !online.peer.destroyed && online.peer.disconnected) {
          try { online.peer.reconnect(); } catch (e) {}
        }
      }, 1500);
    }

    function sendPing() {
      if (!online.isHost && online.connected) send({ t: "ping", t0: now() });
    }

    function maybeStartMatch() {
      if (!online.isHost || !online.connected) return;
      if (!online.myReady || !online.opponentReady) return;
      if (online.phase !== "lobby" && online.phase !== "result") return;

      var seed = Math.floor(Math.random() * 0xffffffff) >>> 0;
      var wordIds = [];
      if (typeof opts.buildQueue === "function") {
        try { wordIds = opts.buildQueue(online.settings, seed) || []; } catch (e) { wordIds = []; }
      }
      if (!Array.isArray(wordIds) || wordIds.length === 0) {
        resetReady();
        broadcastState();
        emit({ type: "error", message: "Bank kata untuk pengaturan ini kosong. Pilih tingkat lain." });
        return;
      }

      var durationMs = Number(opts.raceDurationMsOverride) || online.settings.durationSec * 1000;
      var startAtHost = now() + countdownMs;
      var race = {
        matchId: "m-" + seed.toString(36) + "-" + now().toString(36),
        seed: seed,
        wordIds: wordIds.slice(),
        settings: sanitizeSettings(online.settings),
        startAtHost: startAtHost,
        endsAtHost: startAtHost + durationMs,
        durationMs: durationMs
      };

      resetMatchState();
      online.matchId = race.matchId;
      currentRace = race;
      online.phase = "racing";
      resetReady();

      send({
        t: "race-start",
        matchId: race.matchId,
        seed: race.seed,
        wordIds: race.wordIds,
        settings: race.settings,
        startAtHost: race.startAtHost,
        endsAtHost: race.endsAtHost,
        durationMs: race.durationMs
      });
      emit({
        type: "race-start",
        matchId: race.matchId,
        seed: race.seed,
        wordIds: race.wordIds.slice(),
        settings: race.settings,
        startAtLocal: race.startAtHost,
        endsAtLocal: race.endsAtHost,
        durationMs: race.durationMs,
        isHost: true
      });
      emitState();

      var delay = Math.max(0, race.endsAtHost + resultGraceMs - now());
      resultTimer = setTimer(function () { finishMatchOnHost(true); }, delay);
    }

    function finishMatchOnHost(fromDeadline) {
      if (!online.isHost || online.phase !== "racing" || !currentRace) return;
      if (!fromDeadline && (!hostFinal || !guestFinal)) return;
      if (resultTimer !== null) clearTimer(resultTimer);
      resultTimer = null;

      var hostStats = sanitizeStats(hostFinal || lastHostProgress);
      var guestStats = sanitizeStats(guestFinal || lastGuestProgress);
      var result = {
        matchId: currentRace.matchId,
        settings: currentRace.settings,
        durationMs: currentRace.durationMs,
        hostName: online.myName,
        guestName: online.opponentName,
        host: hostStats,
        guest: guestStats,
        winner: compareStats(hostStats, guestStats)
      };
      online.phase = "result";
      resetReady();
      send(Object.assign({ t: "result" }, result));
      emit(Object.assign({ type: "result", isHost: true }, result));
      emitState();
    }

    function handleMessage(message) {
      if (!message || typeof message.t !== "string") return;

      if (message.t === "ping") {
        if (online.isHost) send({ t: "pong", t0: message.t0, hostTime: now() });
        return;
      }
      if (message.t === "pong") {
        if (!online.isHost && Number.isFinite(Number(message.t0))) {
          var receivedAt = now();
          var midpoint = (Number(message.t0) + receivedAt) / 2;
          online.clockOffsetMs = Number(message.hostTime) - midpoint;
        }
        return;
      }
      if (message.t === "leave") {
        handleOpponentLeft(online.isHost ? "Lawan keluar dari room." : "Host keluar dari room.");
        return;
      }
      if (message.t === "error") {
        emit({ type: "error", message: String(message.message || "Terjadi kesalahan koneksi.") });
        return;
      }

      if (online.isHost) {
        if (message.t === "hello") {
          online.opponentName = cleanName(message.name, "Pemain 2");
          online.phase = "lobby";
          resetReady();
          send({
            t: "welcome",
            name: online.myName,
            settings: online.settings,
            hostReady: online.myReady,
            guestReady: online.opponentReady
          });
          emit({ type: "opponent-joined", opponentName: online.opponentName });
          emitState();
          return;
        }
        if (message.t === "ready") {
          online.opponentReady = Boolean(message.ready);
          broadcastState();
          maybeStartMatch();
          return;
        }
        if (message.t === "progress" && message.matchId === online.matchId) {
          lastGuestProgress = sanitizeStats(message.stats);
          emit({ type: "opponent-progress", matchId: message.matchId, stats: lastGuestProgress });
          return;
        }
        if (message.t === "final" && message.matchId === online.matchId) {
          guestFinal = sanitizeStats(message.stats);
          lastGuestProgress = guestFinal;
          emit({ type: "opponent-progress", matchId: message.matchId, stats: guestFinal });
          finishMatchOnHost(false);
        }
        return;
      }

      // Tamu.
      if (message.t === "welcome") {
        online.opponentName = cleanName(message.name, "Pemain 1");
        online.settings = sanitizeSettings(message.settings, online.settings);
        online.opponentReady = Boolean(message.hostReady);
        online.myReady = Boolean(message.guestReady);
        online.phase = "lobby";
        sendPing();
        emit({ type: "joined", opponentName: online.opponentName, settings: online.settings });
        emitState();
        return;
      }
      if (message.t === "state") {
        online.settings = sanitizeSettings(message.settings, online.settings);
        online.opponentReady = Boolean(message.hostReady);
        online.myReady = Boolean(message.guestReady);
        if (online.phase !== "racing") online.phase = message.phase === "result" ? "result" : "lobby";
        emitState();
        return;
      }
      if (message.t === "race-start") {
        online.settings = sanitizeSettings(message.settings, online.settings);
        online.matchId = String(message.matchId || "");
        online.phase = "racing";
        resetReady();
        hostFinal = null;
        guestFinal = null;
        lastGuestProgress = null;
        lastHostProgress = null;
        currentRace = {
          matchId: online.matchId,
          seed: Number(message.seed) || 0,
          wordIds: Array.isArray(message.wordIds) ? message.wordIds.slice() : [],
          settings: online.settings,
          startAtHost: Number(message.startAtHost) || now(),
          endsAtHost: Number(message.endsAtHost) || now(),
          durationMs: Number(message.durationMs) || online.settings.durationSec * 1000
        };
        emit({
          type: "race-start",
          matchId: currentRace.matchId,
          seed: currentRace.seed,
          wordIds: currentRace.wordIds.slice(),
          settings: currentRace.settings,
          startAtLocal: currentRace.startAtHost - online.clockOffsetMs,
          endsAtLocal: currentRace.endsAtHost - online.clockOffsetMs,
          durationMs: currentRace.durationMs,
          isHost: false
        });
        emitState();
        return;
      }
      if (message.t === "progress" && message.matchId === online.matchId) {
        lastHostProgress = sanitizeStats(message.stats);
        emit({ type: "opponent-progress", matchId: message.matchId, stats: lastHostProgress });
        return;
      }
      if (message.t === "result") {
        online.phase = "result";
        resetReady();
        emit(Object.assign({}, message, { type: "result", isHost: false }));
        emitState();
      }
    }

    function handleOpponentLeft(message) {
      var wasRacing = online.phase === "racing";
      var opponentName = online.opponentName;
      resetMatchState();
      resetReady();
      online.opponentName = "";

      if (online.isHost) {
        // Room host tetap hidup; host dapat mengundang pemain lain.
        var conn = online.conn;
        online.conn = null;
        online.connected = false;
        try { if (conn) conn.close(); } catch (e) {}
        online.phase = "waiting";
        emit({ type: "opponent-left", message: message, opponentName: opponentName, wasRacing: wasRacing });
        emitState();
        return;
      }

      destroyTransport();
      online.phase = "idle";
      online.roomCode = "";
      emit({ type: "host-left", message: message || "Host keluar dari room.", opponentName: opponentName, wasRacing: wasRacing });
      emitState();
    }

    function wireConnection(conn) {
      online.conn = conn;
      attachIceDiag(conn);
      conn.on("open", function () {
        if (online.conn !== conn) return;
        clearJoinTimers();
        online.connected = true;
        if (!online.isHost) {
          send({ t: "hello", name: online.myName });
        }
        emit({ type: "connected", isHost: online.isHost, roomCode: online.roomCode });
        emitState();
      });
      conn.on("data", function (data) {
        if (online.conn !== conn) return;
        var message = null;
        try { message = typeof data === "string" ? JSON.parse(data) : data; } catch (e) { return; }
        handleMessage(message);
      });
      conn.on("close", function () {
        if (online.conn !== conn) return;
        online.connected = false;
        if (online.phase !== "idle") {
          handleOpponentLeft(online.isHost ? "Lawan terputus dari room." : "Koneksi ke host terputus.");
        }
      });
      conn.on("error", function () {
        if (online.conn !== conn) return;
        clearJoinTimers();
        emit({ type: "error", message: "Koneksi ke lawan mengalami kesalahan." });
      });
    }

    function wireHostPeer(peer) {
      online.peer = peer;
      var openedOnce = false;
      peer.on("open", function () {
        if (online.peer !== peer) return;
        online.reconnecting = false;
        if (openedOnce) {
          emit({ type: "peer-reconnected", roomCode: online.roomCode });
        } else {
          openedOnce = true;
          online.phase = online.connected ? "lobby" : "waiting";
          emit({ type: "waiting", roomCode: online.roomCode });
          emitState();
        }
      });
      peer.on("connection", function (conn) {
        if (online.peer !== peer) {
          try { conn.close(); } catch (e) {}
          return;
        }
        if (online.conn && online.connected) {
          // Room penuh. Beri tahu sebentar, lalu tutup.
          try {
            conn.on("open", function () {
              try { conn.send(JSON.stringify({ t: "error", message: "Room sudah penuh." })); } catch (e) {}
              setTimer(function () { try { conn.close(); } catch (e) {} }, 50);
            });
          } catch (e) {
            try { conn.close(); } catch (e2) {}
          }
          return;
        }
        wireConnection(conn);
      });
      peer.on("disconnected", function () {
        if (online.peer === peer) tryReconnect();
      });
      peer.on("error", function (error) {
        if (online.peer !== peer) return;
        if (error && error.type === "unavailable-id") {
          try { peer.destroy(); } catch (e) {}
          online.roomCode = makeCode();
          var replacement = makePeer(PREFIX + online.roomCode);
          if (replacement) wireHostPeer(replacement);
          return;
        }
        emit({ type: "error", message: "Gagal membuat room. Silakan coba lagi." });
      });
    }

    online.createRoom = function (name, settings) {
      if (!peerReady()) {
        emit({ type: "error", message: "PeerJS tidak dapat dimuat. Periksa internet, lalu muat ulang halaman." });
        return false;
      }
      online.leave(true);
      online.isHost = true;
      online.myName = cleanName(name, "Pemain 1");
      online.opponentName = "";
      online.settings = sanitizeSettings(settings, online.settings);
      online.roomCode = makeCode();
      online.phase = "waiting";
      resetReady();
      resetMatchState();
      var peer = makePeer(PREFIX + online.roomCode);
      if (!peer) {
        emit({ type: "error", message: "PeerJS tidak dapat dimuat. Periksa internet, lalu muat ulang halaman." });
        return false;
      }
      wireHostPeer(peer);
      emitState();
      return true;
    };

    online.joinRoom = function (code, name) {
      if (!peerReady()) {
        emit({ type: "error", message: "PeerJS tidak dapat dimuat. Periksa internet, lalu muat ulang halaman." });
        return false;
      }
      var clean = cleanCode(code);
      if (clean.length < 4) {
        emit({ type: "error", message: "Kode room tidak valid." });
        return false;
      }
      online.leave(true);
      online.isHost = false;
      online.myName = cleanName(name, "Pemain 2");
      online.opponentName = "";
      online.roomCode = clean;
      online.phase = "joining";
      online.clockOffsetMs = 0;
      resetReady();
      resetMatchState();

      var peer = makePeer(null);
      if (!peer) {
        emit({ type: "error", message: "PeerJS tidak dapat dimuat. Periksa internet, lalu muat ulang halaman." });
        return false;
      }
      online.peer = peer;
      clearJoinTimers();
      joinTimer = setTimer(function () { failJoinTimeout(peer, JOIN_STAGE1_MSG); }, joinTimeoutMs);

      peer.on("open", function () {
        if (online.peer !== peer) return;
        if (joinTimer !== null) clearTimer(joinTimer);
        joinTimer = null;
        connTimer = setTimer(function () { failJoinTimeout(peer, JOIN_STAGE2_MSG); }, connTimeoutMs);
        var conn = peer.connect(PREFIX + online.roomCode, { reliable: true });
        wireConnection(conn);
      });
      peer.on("disconnected", function () {
        if (online.peer === peer) tryReconnect();
      });
      peer.on("error", function (error) {
        if (online.peer !== peer) return;
        clearJoinTimers();
        if (error && error.type === "peer-unavailable") {
          var failedCode = online.roomCode;
          var failedName = online.myName;
          destroyTransport();
          online.roomCode = failedCode;
          online.myName = failedName;
          online.phase = "idle";
          emit({
            type: "error",
            canRetry: true,
            roomCode: failedCode,
            message: "Room " + failedCode + " tidak ditemukan. Pastikan host masih membuka tab KosFly, lalu coba lagi."
          });
          emitState();
          return;
        }
        emit({ type: "error", message: "Gagal bergabung ke room. Silakan coba lagi.", canRetry: true });
      });
      emitState();
      return true;
    };

    online.retryJoin = function () {
      if (!online.roomCode || online.isHost) return false;
      return online.joinRoom(online.roomCode, online.myName);
    };

    online.updateSettings = function (settings) {
      if (!online.isHost) return false;
      if (online.phase === "racing") return false;
      online.settings = sanitizeSettings(settings, online.settings);
      resetReady();
      broadcastState();
      return true;
    };

    online.setReady = function (ready) {
      if (!online.connected) return false;
      if (online.phase !== "lobby" && online.phase !== "result") return false;
      online.myReady = Boolean(ready);
      if (online.isHost) {
        broadcastState();
        maybeStartMatch();
      } else {
        sendPing();
        send({ t: "ready", ready: online.myReady });
        emitState();
      }
      return true;
    };

    function flushProgress() {
      if (!pendingProgress) return;
      var stats = pendingProgress;
      pendingProgress = null;
      lastProgressSentAt = now();
      send({ t: "progress", matchId: online.matchId, stats: stats });
    }

    online.sendProgress = function (stats, force) {
      if (online.phase !== "racing" || !online.matchId) return false;
      var clean = sanitizeStats(stats);
      if (online.isHost) lastHostProgress = clean;
      else lastGuestProgress = clean;
      emit({ type: "own-progress", matchId: online.matchId, stats: clean });

      pendingProgress = clean;
      var elapsed = now() - lastProgressSentAt;
      if (force || elapsed >= progressThrottleMs) {
        if (progressTimer !== null) clearTimer(progressTimer);
        progressTimer = null;
        flushProgress();
      } else if (progressTimer === null) {
        progressTimer = setTimer(function () {
          progressTimer = null;
          flushProgress();
        }, Math.max(0, progressThrottleMs - elapsed));
      }
      return true;
    };

    online.submitFinal = function (stats) {
      if (online.phase !== "racing" || !online.matchId) return false;
      var clean = sanitizeStats(stats);
      if (progressTimer !== null) clearTimer(progressTimer);
      progressTimer = null;
      pendingProgress = null;
      if (online.isHost) {
        hostFinal = clean;
        lastHostProgress = clean;
        send({ t: "progress", matchId: online.matchId, stats: clean });
        emit({ type: "own-progress", matchId: online.matchId, stats: clean });
        finishMatchOnHost(false);
      } else {
        guestFinal = clean;
        lastGuestProgress = clean;
        send({ t: "final", matchId: online.matchId, stats: clean });
        emit({ type: "own-progress", matchId: online.matchId, stats: clean });
      }
      return true;
    };

    online.leave = function (quiet) {
      var hadRoom = Boolean(online.peer || online.conn || online.roomCode);
      if (!quiet && online.connected) send({ t: "leave" });
      resetMatchState();
      resetReady();
      destroyTransport();
      online.phase = "idle";
      online.roomCode = "";
      online.opponentName = "";
      online.connected = false;
      if (hadRoom && !quiet) emit({ type: "left" });
      emitState();
    };

    online.inviteLink = function () {
      if (!online.roomCode) return "";
      var base = opts.inviteBase;
      if (!base && global.location) {
        base = global.location.origin && global.location.origin !== "null"
          ? global.location.origin + global.location.pathname
          : String(global.location.href || "").split(/[?#]/)[0];
      }
      return String(base || "") + "?join=" + online.roomCode;
    };

    online.getState = function () {
      return {
        isHost: online.isHost,
        connected: online.connected,
        phase: online.phase,
        roomCode: online.roomCode,
        myName: online.myName,
        opponentName: online.opponentName,
        settings: Object.assign({}, online.settings),
        myReady: online.myReady,
        opponentReady: online.opponentReady,
        matchId: online.matchId,
        clockOffsetMs: online.clockOffsetMs
      };
    };

    if (typeof document !== "undefined" && document.addEventListener) {
      document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "visible") tryReconnect();
      });
    }
    if (global && global.addEventListener) {
      global.addEventListener("online", tryReconnect);
    }

    return online;
  }

  global.KosFlyOnline = {
    create: createOnline,
    sanitizeSettings: sanitizeSettings,
    sanitizeStats: sanitizeStats,
    createProgressAnimator: createProgressAnimator,
    createHudScheduler: createHudScheduler,
    compareStats: compareStats,
    peerOptions: peerOptions
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = global.KosFlyOnline;
  }

  // ---------------------------------------------------------------------------
  // Antarmuka Main Bareng. Bagian ini hanya berjalan di browser dan memakai
  // adapter window.KosFlyApp dari app.js.
  // ---------------------------------------------------------------------------
  if (typeof document === "undefined" || !global.KosFlyApp) return;

  var app = global.KosFlyApp;
  var els = {};
  [
    "btn-multiplayer", "multiplayer-backdrop", "multiplayer-panel", "btn-close-multiplayer",
    "mp-name", "btn-mp-create", "mp-join-code", "btn-mp-join", "mp-status", "mp-room-box",
    "mp-room-code", "mp-invite-link", "btn-mp-copy", "mp-players", "mp-my-name", "mp-my-ready",
    "mp-opponent-name", "mp-opponent-ready", "mp-direction", "mp-level", "mp-mode",
    "mp-duration", "btn-mp-ready", "btn-mp-leave", "btn-mp-retry", "race-hud",
    "race-my-name", "race-my-score", "race-my-bar", "race-opponent-name",
    "race-opponent-score", "race-opponent-bar", "race-timer", "race-countdown",
    "race-result", "race-result-title", "race-result-detail", "btn-race-rematch",
    "btn-race-leave", "race-result-status"
  ].forEach(function (id) { els[id] = document.getElementById(id); });

  if (!els["btn-multiplayer"] || !els["multiplayer-panel"]) return;

  var panelOpen = false;
  var ownStats = sanitizeStats(null);
  var opponentStats = sanitizeStats(null);
  var raceEndsAtLocal = 0;
  var raceStartsAtLocal = 0;
  var lastJoinCode = "";
  var progressAnimator = createProgressAnimator({
    reducedMotion: Boolean(
      global.matchMedia && global.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
  });
  var hudTextCache = {};
  var lastBarTransform = { mine: "", opponent: "" };
  var hudScheduler = createHudScheduler({
    graceMs: RESULT_GRACE_MS,
    getTimes: function () {
      return {
        startsAt: raceStartsAtLocal,
        endsAt: raceEndsAtLocal,
        graceMs: RESULT_GRACE_MS
      };
    },
    isBarSettled: function () { return progressAnimator.isSettled(); },
    onFrame: function (nowMs) { handleHudFrame(nowMs); }
  });

  var online = createOnline({
    settings: app.getSoloSettings(),
    buildQueue: function (settings, seed) {
      return app.buildRaceQueue(settings, seed, 200);
    },
    onEvent: handleOnlineEvent
  });

  function setStatus(message, isError) {
    if (!els["mp-status"]) return;
    els["mp-status"].textContent = message || "";
    els["mp-status"].classList.toggle("is-error", Boolean(isError));
  }

  function openPanel() {
    if (online.phase === "idle") online.settings = sanitizeSettings(app.getSoloSettings());
    panelOpen = true;
    els["multiplayer-backdrop"].hidden = false;
    els["multiplayer-panel"].hidden = false;
    els["btn-multiplayer"].setAttribute("aria-expanded", "true");
    renderPanel();
    if (els["mp-name"]) els["mp-name"].focus({ preventScroll: true });
  }

  function closePanel() {
    panelOpen = false;
    els["multiplayer-backdrop"].hidden = true;
    els["multiplayer-panel"].hidden = true;
    els["btn-multiplayer"].setAttribute("aria-expanded", "false");
  }

  function currentFormSettings() {
    return sanitizeSettings({
      direction: els["mp-direction"].value,
      level: Number(els["mp-level"].value),
      mode: els["mp-mode"].value,
      durationSec: Number(els["mp-duration"].value)
    }, online.settings);
  }

  function renderSettings(settings) {
    els["mp-direction"].value = settings.direction;
    els["mp-level"].value = String(settings.level);
    els["mp-mode"].value = settings.mode;
    els["mp-duration"].value = String(settings.durationSec);
  }

  function renderPanel() {
    var state = online.getState();
    var inRoom = state.phase !== "idle";
    var canEditSettings = state.isHost && state.phase !== "racing";
    renderSettings(state.settings);

    ["mp-direction", "mp-level", "mp-mode", "mp-duration"].forEach(function (id) {
      els[id].disabled = !canEditSettings;
    });
    els["btn-mp-create"].disabled = inRoom;
    els["btn-mp-join"].disabled = inRoom;
    els["mp-join-code"].disabled = inRoom;
    els["mp-name"].disabled = inRoom;
    els["mp-room-box"].hidden = !state.roomCode;
    els["mp-room-code"].textContent = state.roomCode || "-";
    els["mp-invite-link"].value = state.roomCode ? online.inviteLink() : "";
    els["mp-players"].hidden = !inRoom;
    els["mp-my-name"].textContent = state.myName || "Anda";
    els["mp-my-ready"].textContent = state.myReady ? "Siap" : "Belum siap";
    els["mp-opponent-name"].textContent = state.opponentName || "Menunggu lawan";
    els["mp-opponent-ready"].textContent = state.connected
      ? (state.opponentReady ? "Siap" : "Belum siap")
      : "Belum terhubung";
    els["btn-mp-ready"].hidden = !(state.connected && (state.phase === "lobby" || state.phase === "result"));
    els["btn-mp-ready"].textContent = state.myReady ? "Batalkan Siap" : "Siap";
    els["btn-mp-leave"].hidden = !inRoom;
    els["btn-mp-retry"].hidden = !(lastJoinCode && state.phase === "idle");
    els["btn-multiplayer"].classList.toggle("is-active-room", inRoom);
  }

  function setHudText(id, text) {
    if (hudTextCache[id] === text) return;
    hudTextCache[id] = text;
    els[id].textContent = text;
  }

  function writeBarTransforms(state) {
    var mine = "scaleX(" + state.ownRatio.toFixed(5) + ")";
    var opponent = "scaleX(" + state.opponentRatio.toFixed(5) + ")";
    if (lastBarTransform.mine !== mine) {
      lastBarTransform.mine = mine;
      els["race-my-bar"].style.transform = mine;
    }
    if (lastBarTransform.opponent !== opponent) {
      lastBarTransform.opponent = opponent;
      els["race-opponent-bar"].style.transform = opponent;
    }
  }

  function renderBars() {
    setHudText("race-my-name", online.myName || "Anda");
    setHudText("race-opponent-name", online.opponentName || "Lawan");
    setHudText(
      "race-my-score",
      (ownStats.displayScore ?? ownStats.score) + " huruf sementara · " + ownStats.correctWords + " kata"
    );
    setHudText(
      "race-opponent-score",
      (opponentStats.displayScore ?? opponentStats.score) + " huruf sementara · " + opponentStats.correctWords + " kata"
    );
    var nowMs = Date.now();
    // Tetapkan timestamp animator sebelum target berubah agar frame
    // pertama setelah idle tidak memakai dt lama yang dibatasi 100ms.
    progressAnimator.frame(nowMs);
    var barState = progressAnimator.setTargets(
      ownStats.displayScore ?? ownStats.score,
      opponentStats.displayScore ?? opponentStats.score
    );
    if (raceEndsAtLocal > 0 && nowMs >= raceEndsAtLocal + RESULT_GRACE_MS) {
      barState = progressAnimator.snapToTargets();
      hudScheduler.stop();
    }
    writeBarTransforms(barState);
    if (!els["race-hud"].hidden) hudScheduler.wake(false);
  }

  function stopHudTimer() {
    hudScheduler.stop();
  }

  function updateHudClock(nowMs) {
    if (nowMs < raceStartsAtLocal) {
      var count = Math.ceil((raceStartsAtLocal - nowMs) / 1000);
      els["race-countdown"].hidden = false;
      setHudText("race-countdown", String(Math.max(1, Math.min(3, count))));
      setHudText("race-timer", "Bersiap");
      return;
    }
    els["race-countdown"].hidden = true;
    var remaining = Math.max(0, raceEndsAtLocal - nowMs);
    setHudText("race-timer", Math.ceil(remaining / 1000) + " detik");
  }

  function handleHudFrame(nowMs) {
    if (els["race-hud"].hidden) {
      hudScheduler.stop();
      return;
    }
    updateHudClock(nowMs);
    if (typeof app.tickRace === "function") app.tickRace(nowMs);
    writeBarTransforms(progressAnimator.frame(nowMs));
  }

  function startHudClock() {
    hudScheduler.stop();
    hudScheduler.start();
  }

  function showRaceHud(startAtLocal, endsAtLocal) {
    raceStartsAtLocal = startAtLocal;
    raceEndsAtLocal = endsAtLocal;
    ownStats = sanitizeStats(null);
    opponentStats = sanitizeStats(null);
    progressAnimator.reset(0, 0, Math.max(1, (endsAtLocal - startAtLocal) / 1000));
    hudTextCache = {};
    lastBarTransform = { mine: "", opponent: "" };
    els["race-hud"].hidden = false;
    els["race-result"].hidden = true;
    renderBars();
    updateHudClock(Date.now());
    startHudClock();
  }

  function hideRaceHud() {
    stopHudTimer();
    els["race-hud"].hidden = true;
    els["race-countdown"].hidden = true;
  }

  function formatStatsLine(name, stats) {
    return name + ": " + stats.score + " huruf benar · " +
      Math.round(stats.accuracy * 100) + "% akurasi · " + stats.wpm + " WPM · " +
      stats.correctWords + " kata benar";
  }

  function showResult(event) {
    hideRaceHud();
    var mine = event.isHost ? event.host : event.guest;
    var theirs = event.isHost ? event.guest : event.host;
    var myName = event.isHost ? event.hostName : event.guestName;
    var opponentName = event.isHost ? event.guestName : event.hostName;
    var iWon = (event.isHost && event.winner === "host") || (!event.isHost && event.winner === "guest");
    els["race-result-title"].textContent = event.winner === "draw"
      ? "Hasil Seri"
      : (iWon ? "Anda Menang" : opponentName + " Menang");
    els["race-result-detail"].textContent =
      formatStatsLine(myName, mine) + "\n" + formatStatsLine(opponentName, theirs);
    els["race-result-status"].textContent = "Tekan Tanding Ulang bila ingin bermain lagi dengan pengaturan yang sama.";
    els["btn-race-rematch"].textContent = "Tanding Ulang";
    els["race-result"].hidden = false;
    renderPanel();
  }

  function leaveRoomToSolo(message) {
    hideRaceHud();
    els["race-result"].hidden = true;
    app.cancelRace(true);
    app.setLobbyLocked(false);
    if (message) setStatus(message, false);
    renderPanel();
  }

  function handleOnlineEvent(event) {
    if (event.type === "waiting") {
      setStatus("Room dibuat. Bagikan kode atau tautan undangan kepada lawan.");
      app.setLobbyLocked(true);
    } else if (event.type === "connected") {
      setStatus(online.isHost ? "Lawan terhubung. Menunggu nama lawan." : "Terhubung ke host.");
      app.setLobbyLocked(true);
    } else if (event.type === "opponent-joined") {
      setStatus(event.opponentName + " bergabung. Atur lomba, lalu kedua pemain menekan Siap.");
    } else if (event.type === "joined") {
      setStatus("Berhasil bergabung. Host menentukan pengaturan lomba.");
      app.applySettings(event.settings);
      app.setLobbyLocked(true);
    } else if (event.type === "state") {
      app.applySettings(event.settings);
      if (event.phase !== "idle") app.setLobbyLocked(true);
    } else if (event.type === "race-start") {
      closePanel();
      els["race-result"].hidden = true;
      app.applySettings(event.settings, { preview: false });
      app.setLobbyLocked(true);
      showRaceHud(event.startAtLocal, event.endsAtLocal);
      app.startRace({
        wordIds: event.wordIds,
        settings: event.settings,
        startAtLocal: event.startAtLocal,
        endsAtLocal: event.endsAtLocal,
        onProgress: function (stats, force) { online.sendProgress(stats, force); },
        onFinish: function (stats) { online.submitFinal(stats); }
      });
    } else if (event.type === "own-progress") {
      ownStats = event.stats;
      renderBars();
      return;
    } else if (event.type === "opponent-progress") {
      opponentStats = event.stats;
      renderBars();
      return;
    } else if (event.type === "result") {
      app.cancelRace(false);
      showResult(event);
    } else if (event.type === "opponent-left") {
      leaveRoomToSolo(event.message + " Room masih terbuka untuk lawan lain.");
      openPanel();
    } else if (event.type === "host-left") {
      leaveRoomToSolo(event.message);
      openPanel();
    } else if (event.type === "left") {
      leaveRoomToSolo("Anda keluar dari room.");
    } else if (event.type === "peer-disconnected") {
      setStatus("Koneksi sinyal terputus. Mencoba menyambung kembali.", true);
    } else if (event.type === "peer-reconnected") {
      setStatus("Koneksi sinyal tersambung kembali.");
    } else if (event.type === "error") {
      if (event.canRetry && event.roomCode) lastJoinCode = event.roomCode;
      setStatus(event.message, true);
      if (online.phase === "idle") app.setLobbyLocked(false);
      openPanel();
    }
    renderPanel();
  }

  els["btn-multiplayer"].addEventListener("click", function () {
    if (panelOpen) closePanel();
    else openPanel();
  });
  els["btn-close-multiplayer"].addEventListener("click", closePanel);
  els["multiplayer-backdrop"].addEventListener("click", closePanel);

  els["btn-mp-create"].addEventListener("click", function () {
    lastJoinCode = "";
    var settings = currentFormSettings();
    app.applySettings(settings);
    online.createRoom(els["mp-name"].value, settings);
    renderPanel();
  });

  function joinFromForm() {
    var code = cleanCode(els["mp-join-code"].value);
    lastJoinCode = code;
    online.joinRoom(code, els["mp-name"].value);
    renderPanel();
  }
  els["btn-mp-join"].addEventListener("click", joinFromForm);
  els["mp-join-code"].addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
      event.preventDefault();
      joinFromForm();
    }
  });
  els["btn-mp-retry"].addEventListener("click", function () {
    if (lastJoinCode) els["mp-join-code"].value = lastJoinCode;
    if (!online.retryJoin()) joinFromForm();
    renderPanel();
  });

  ["mp-direction", "mp-level", "mp-mode", "mp-duration"].forEach(function (id) {
    els[id].addEventListener("change", function () {
      if (!online.isHost) return;
      var settings = currentFormSettings();
      app.applySettings(settings);
      online.updateSettings(settings);
      renderPanel();
    });
  });

  els["btn-mp-ready"].addEventListener("click", function () {
    online.setReady(!online.myReady);
    renderPanel();
  });
  els["btn-mp-leave"].addEventListener("click", function () {
    online.leave(false);
    closePanel();
  });
  els["btn-mp-copy"].addEventListener("click", function () {
    var link = els["mp-invite-link"].value;
    if (!link) return;
    function done() { setStatus("Tautan undangan disalin."); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(done, function () {
        els["mp-invite-link"].select();
        setStatus("Tautan dipilih. Salin tautan tersebut untuk dibagikan.");
      });
    } else {
      els["mp-invite-link"].select();
      setStatus("Tautan dipilih. Salin tautan tersebut untuk dibagikan.");
    }
  });

  els["btn-race-rematch"].addEventListener("click", function () {
    var nextReady = !online.myReady;
    online.setReady(nextReady);
    els["btn-race-rematch"].textContent = nextReady ? "Menunggu Lawan Siap" : "Tanding Ulang";
    els["race-result-status"].textContent = nextReady
      ? "Anda siap. Lomba baru dimulai setelah lawan juga menekan Tanding Ulang."
      : "Tekan Tanding Ulang bila ingin bermain lagi dengan pengaturan yang sama.";
    renderPanel();
  });
  els["btn-race-leave"].addEventListener("click", function () {
    online.leave(false);
    closePanel();
  });

  document.addEventListener("keydown", function (event) {
    if (panelOpen && event.key === "Escape") {
      event.preventDefault();
      closePanel();
    }
  });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && !els["race-hud"].hidden) {
      hudScheduler.wake(true);
    }
  });
  global.addEventListener("beforeunload", function () {
    online.leave(false);
  });

  renderSettings(sanitizeSettings(app.getSoloSettings()));
  renderPanel();

  var joinParam = "";
  try {
    joinParam = cleanCode(new URLSearchParams(global.location.search).get("join"));
  } catch (e) {}
  if (joinParam) {
    lastJoinCode = joinParam;
    els["mp-join-code"].value = joinParam;
    setStatus("Kode undangan terisi. Isi nama Anda, lalu tekan Gabung Room.");
    openPanel();
  }

  global.KosFlyMultiplayer = online;
})(typeof window !== "undefined" ? window : globalThis);
