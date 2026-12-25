// KosFly — Main Bareng 1 lawan 1 (PeerJS / WebRTC, P2P).
// Host adalah wasit: host menentukan pengaturan, seed, urutan kata, waktu
// mulai, dan hasil akhir. Tamu tidak pernah menentukan hasil sendiri.
//
// Pesan (JSON lewat DataConnection reliable):
//   tamu -> host : hello {name, claimId?} | ready {ready} | ping {t0}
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
    var rejoinDelaysMs = Array.isArray(opts.rejoinDelaysMs) && opts.rejoinDelaysMs.length
      ? opts.rejoinDelaysMs.map(Number) : [1000, 2000, 4000];
    var rejoinAttemptTimeoutMs = Number(opts.rejoinAttemptTimeoutMs) || 6000;
    var hostGraceMs = Number(opts.hostGraceMs) || 30000;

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
      visibility: "private", // private | public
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
    var pendingHelloTimer = null;
    var helloReceived = false;
    var welcomed = false;
    var joinClaimId = "";
    var leaving = false;
    var graceTimer = null;
    var graceStartedAt = 0;
    var rejoinActive = false;
    var rejoinAttempts = 0;
    var rejoinTimer = null;
    var rejoinDeadlineTimer = null;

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
        visibility: online.visibility,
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
      clearGrace();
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

    function clearGrace() {
      if (graceTimer !== null) clearTimer(graceTimer);
      graceTimer = null;
      graceStartedAt = 0;
    }

    function clearRejoinTimers() {
      if (rejoinTimer !== null) clearTimer(rejoinTimer);
      if (rejoinDeadlineTimer !== null) clearTimer(rejoinDeadlineTimer);
      rejoinTimer = null;
      rejoinDeadlineTimer = null;
    }

    function cancelRejoin() {
      rejoinActive = false;
      rejoinAttempts = 0;
      clearRejoinTimers();
    }

    function scheduleResultTimer() {
      if (resultTimer !== null) clearTimer(resultTimer);
      resultTimer = null;
      if (!online.isHost || !currentRace) return;
      var delay = Math.max(0, currentRace.endsAtHost + resultGraceMs - now());
      resultTimer = setTimer(function () { finishMatchOnHost(true); }, delay);
    }

    function destroyTransport() {
      clearJoinTimers();
      if (pendingHelloTimer !== null) clearTimer(pendingHelloTimer);
      pendingHelloTimer = null;
      helloReceived = false;
      welcomed = false;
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

      scheduleResultTimer();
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
        handleOpponentLeft(online.isHost ? "Lawan keluar dari room." : "Host keluar dari room.", true);
        return;
      }
      if (message.t === "error") {
        var errorMessage = String(message.message || "Terjadi kesalahan koneksi.");
        if (!online.isHost && !welcomed && online.phase === "joining") {
          var failedCode = online.roomCode;
          var failedName = online.myName;
          var failedVisibility = online.visibility;
          destroyTransport();
          online.roomCode = failedCode;
          online.myName = failedName;
          online.visibility = failedVisibility;
          online.phase = "idle";
          emit({ type: "error", message: errorMessage, canRetry: failedVisibility !== "public", roomCode: failedCode, visibility: failedVisibility });
          emitState();
          return;
        }
        emit({ type: "error", message: errorMessage });
        return;
      }

      if (online.isHost) {
        if (message.t === "hello") {
          if (helloReceived) return;
          helloReceived = true;
          if (pendingHelloTimer !== null) clearTimer(pendingHelloTimer);
          pendingHelloTimer = null;
          var guestName = cleanName(message.name, "Pemain 2");
          var acceptGuest = function () {
            if (!online.conn || !online.connected || online.phase !== "waiting") return;
            online.opponentName = guestName;
            online.phase = "lobby";
            resetReady();
            send({
              t: "welcome",
              name: online.myName,
              settings: online.settings,
              hostReady: online.myReady,
              guestReady: online.opponentReady
            });
            emit({ type: "opponent-joined", opponentName: online.opponentName, visibility: online.visibility });
            emitState();
          };
          var rejectGuest = function (reason) {
            var conn = online.conn;
            try {
              if (conn) conn.send(JSON.stringify({ t: "error", message: reason }));
            } catch (e) {}
            online.conn = null;
            online.connected = false;
            helloReceived = false;
            online.phase = "waiting";
            setTimer(function () { try { if (conn) conn.close(); } catch (e) {} }, 50);
            emit({ type: "public-claim-rejected", message: reason, visibility: online.visibility });
            emitState();
          };
          if (message.rejoinMatchId && currentRace &&
              String(message.rejoinMatchId) === online.matchId &&
              online.phase === "racing" && graceTimer !== null) {
            // Tamu yang sama menyambung kembali di tengah lomba. State
            // lomba dipertahankan selama masa tenggang; endsAt digeser
            // sejauh waktu putus agar tidak ada pihak yang dirugikan.
            var downtimeMs = Math.max(0, now() - graceStartedAt);
            clearGrace();
            online.opponentName = guestName;
            currentRace.endsAtHost += downtimeMs;
            if (!guestFinal && currentRace.endsAtHost - now() < 3000) {
              currentRace.endsAtHost = now() + 3000;
            }
            scheduleResultTimer();
            send({
              t: "welcome",
              name: online.myName,
              settings: online.settings,
              hostReady: false,
              guestReady: false,
              rejoined: true
            });
            send({
              t: "race-resync",
              matchId: currentRace.matchId,
              seed: currentRace.seed,
              wordIds: currentRace.wordIds.slice(),
              settings: currentRace.settings,
              startAtHost: currentRace.startAtHost,
              endsAtHost: currentRace.endsAtHost,
              durationMs: currentRace.durationMs,
              hostProgress: lastHostProgress,
              guestProgress: lastGuestProgress
            });
            emit({ type: "opponent-rejoined", opponentName: online.opponentName, downtimeMs: downtimeMs });
            emit({
              type: "race-resync",
              matchId: currentRace.matchId,
              settings: currentRace.settings,
              startAtLocal: currentRace.startAtHost,
              endsAtLocal: currentRace.endsAtHost,
              durationMs: currentRace.durationMs,
              opponentProgress: lastGuestProgress,
              isHost: true
            });
            emitState();
            return;
          }
          if (online.phase === "racing") {
            var busyConn = online.conn;
            try {
              if (busyConn) busyConn.send(JSON.stringify({ t: "error", message: "Lomba sedang berlangsung." }));
            } catch (e) {}
            online.conn = null;
            online.connected = false;
            helloReceived = false;
            setTimer(function () { try { if (busyConn) busyConn.close(); } catch (e) {} }, 50);
            return;
          }
          if (online.visibility === "public") {
            if (typeof opts.verifyPublicClaim !== "function") {
              rejectGuest("Reservasi room publik tidak dapat diverifikasi.");
              return;
            }
            Promise.resolve()
              .then(function () { return opts.verifyPublicClaim(String(message.claimId || "")); })
              .then(function (valid) {
                if (valid) acceptGuest();
                else rejectGuest("Reservasi room publik tidak valid atau sudah kedaluwarsa.");
              })
              .catch(function () {
                rejectGuest("Reservasi room publik tidak dapat diverifikasi.");
              });
          } else {
            acceptGuest();
          }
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
        welcomed = true;
        online.opponentName = cleanName(message.name, "Pemain 1");
        online.settings = sanitizeSettings(message.settings, online.settings);
        online.opponentReady = Boolean(message.hostReady);
        online.myReady = Boolean(message.guestReady);
        sendPing(); // ukur ulang offset jam setelah menyambung kembali
        if (message.rejoined && currentRace) {
          online.phase = "racing";
          emit({ type: "rejoined", opponentName: online.opponentName, settings: online.settings });
        } else {
          online.phase = "lobby";
          emit({ type: "joined", opponentName: online.opponentName, settings: online.settings });
        }
        emitState();
        return;
      }
      if (message.t === "race-resync") {
        if (!currentRace || String(message.matchId || "") !== online.matchId) return;
        cancelRejoin();
        online.settings = sanitizeSettings(message.settings, online.settings);
        online.phase = "racing";
        currentRace = {
          matchId: online.matchId,
          seed: Number(message.seed) || currentRace.seed,
          wordIds: Array.isArray(message.wordIds) ? message.wordIds.slice() : currentRace.wordIds,
          settings: online.settings,
          startAtHost: Number(message.startAtHost) || currentRace.startAtHost,
          endsAtHost: Number(message.endsAtHost) || currentRace.endsAtHost,
          durationMs: Number(message.durationMs) || currentRace.durationMs
        };
        lastHostProgress = sanitizeStats(message.hostProgress);
        emit({
          type: "race-resync",
          matchId: currentRace.matchId,
          settings: currentRace.settings,
          startAtLocal: currentRace.startAtHost - online.clockOffsetMs,
          endsAtLocal: currentRace.endsAtHost - online.clockOffsetMs,
          durationMs: currentRace.durationMs,
          opponentProgress: lastHostProgress,
          isHost: false
        });
        // Kirim ulang progres/final terakhir: yang terkirim saat putus hilang.
        if (guestFinal) send({ t: "final", matchId: online.matchId, stats: guestFinal });
        else if (lastGuestProgress) {
          send({ t: "progress", matchId: online.matchId, stats: lastGuestProgress });
        }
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

    function opponentLeftFinal(message, rejoinFailed) {
      var wasRacing = online.phase === "racing";
      var opponentName = online.opponentName;
      var code = online.roomCode;
      cancelRejoin();
      resetMatchState();
      resetReady();
      online.opponentName = "";

      if (online.isHost) {
        // Room host tetap hidup; host dapat mengundang pemain lain.
        helloReceived = false;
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
      // Kode dipertahankan bila auto-rejoin gagal agar COBA LAGI manual bisa.
      online.roomCode = rejoinFailed ? code : "";
      emit({
        type: rejoinFailed ? "rejoin-failed" : "host-left",
        message: message || "Host keluar dari room.",
        opponentName: opponentName,
        wasRacing: wasRacing,
        roomCode: online.roomCode
      });
      emitState();
    }

    function startHostGrace() {
      if (graceTimer !== null) return;
      graceStartedAt = now();
      helloReceived = false;
      var conn = online.conn;
      online.conn = null;
      online.connected = false;
      try { if (conn) conn.close(); } catch (e) {}
      // Jam lomba dibekukan selama tenggang: timer hasil dihentikan dan
      // endsAt digeser sejauh waktu putus saat tamu kembali.
      if (resultTimer !== null) clearTimer(resultTimer);
      resultTimer = null;
      emit({
        type: "opponent-disconnected",
        opponentName: online.opponentName,
        graceMs: hostGraceMs
      });
      emitState();
      graceTimer = setTimer(function () {
        graceTimer = null;
        graceStartedAt = 0;
        opponentLeftFinal("Lawan terputus dari room.");
      }, hostGraceMs);
    }

    function scheduleRejoinAttempt() {
      if (!rejoinActive || leaving) return;
      if (rejoinAttempts >= rejoinDelaysMs.length) {
        opponentLeftFinal("Koneksi ke host terputus dan tidak dapat disambung kembali.", true);
        return;
      }
      var delay = rejoinDelaysMs[rejoinAttempts];
      rejoinAttempts++;
      emit({
        type: "rejoining",
        attempt: rejoinAttempts,
        maxAttempts: rejoinDelaysMs.length,
        roomCode: online.roomCode
      });
      rejoinTimer = setTimer(function () {
        rejoinTimer = null;
        attemptRejoin();
      }, delay);
    }

    function attemptRejoin() {
      if (!rejoinActive || leaving) return;
      var peer = makePeer(null);
      if (!peer) {
        scheduleRejoinAttempt();
        return;
      }
      online.peer = peer;
      welcomed = false;
      rejoinDeadlineTimer = setTimer(function () {
        rejoinDeadlineTimer = null;
        if (!rejoinActive || leaving) return;
        destroyTransport();
        scheduleRejoinAttempt();
      }, rejoinAttemptTimeoutMs);
      peer.on("open", function () {
        if (online.peer !== peer || !rejoinActive) return;
        var conn = peer.connect(PREFIX + online.roomCode, { reliable: true });
        wireConnection(conn);
      });
      peer.on("disconnected", function () {
        if (online.peer === peer) tryReconnect();
      });
      peer.on("error", function (error) {
        if (online.peer !== peer || !rejoinActive) return;
        if (error && error.type === "peer-unavailable") {
          if (rejoinDeadlineTimer !== null) clearTimer(rejoinDeadlineTimer);
          rejoinDeadlineTimer = null;
          destroyTransport();
          scheduleRejoinAttempt();
        }
      });
    }

    function startGuestRejoin() {
      if (rejoinActive) return;
      rejoinActive = true;
      rejoinAttempts = 0;
      // Transport lama dibuang, tetapi state lomba, kode room, dan nama
      // dipertahankan agar lomba yang sama dapat dilanjutkan.
      destroyTransport();
      online.phase = "racing";
      emitState();
      scheduleRejoinAttempt();
    }

    function handleOpponentLeft(message, intentional) {
      if (!intentional && !leaving && online.phase === "racing" && currentRace) {
        if (online.isHost) startHostGrace();
        else startGuestRejoin();
        return;
      }
      opponentLeftFinal(message);
    }

    function wireConnection(conn) {
      online.conn = conn;
      attachIceDiag(conn);
      conn.on("open", function () {
        if (online.conn !== conn) return;
        clearJoinTimers();
        online.connected = true;
        if (!online.isHost) {
          // Ping dulu agar offset jam segar sebelum race-resync tiba.
          if (rejoinActive) sendPing();
          send({
            t: "hello",
            name: online.myName,
            claimId: joinClaimId || undefined,
            rejoinMatchId: rejoinActive ? online.matchId : undefined
          });
        } else if (!helloReceived) {
          if (pendingHelloTimer !== null) clearTimer(pendingHelloTimer);
          pendingHelloTimer = setTimer(function () {
            if (online.conn !== conn || helloReceived) return;
            online.conn = null;
            online.connected = false;
            online.phase = "waiting";
            try { conn.close(); } catch (e) {}
            emit({ type: "pending-guest-timeout", visibility: online.visibility });
            emitState();
          }, Number(opts.helloTimeoutMs) || 5000);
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
        if (online.isHost && !helloReceived && online.phase === "waiting") {
          if (pendingHelloTimer !== null) clearTimer(pendingHelloTimer);
          pendingHelloTimer = null;
          online.conn = null;
          emit({ type: "pending-guest-left", visibility: online.visibility });
          emitState();
          return;
        }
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
          emit({ type: "waiting", roomCode: online.roomCode, visibility: online.visibility, settings: online.settings, myName: online.myName });
          emitState();
        }
      });
      peer.on("connection", function (conn) {
        if (online.peer !== peer) {
          try { conn.close(); } catch (e) {}
          return;
        }
        if (online.conn && graceTimer !== null) {
          // Koneksi lama setengah terbuka; ganti dengan sambungan baru
          // agar tamu yang kembali tidak ditolak sebagai room penuh.
          var stale = online.conn;
          online.conn = null;
          online.connected = false;
          helloReceived = false;
          try { stale.close(); } catch (e) {}
        }
        if (online.conn) {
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

    online.createRoom = function (name, settings, options) {
      if (!peerReady()) {
        emit({ type: "error", message: "PeerJS tidak dapat dimuat. Periksa internet, lalu muat ulang halaman." });
        return false;
      }
      online.leave(true);
      online.isHost = true;
      online.visibility = options && options.visibility === "public" ? "public" : "private";
      joinClaimId = "";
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

    online.joinRoom = function (code, name, options) {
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
      online.visibility = options && options.visibility === "public" ? "public" : "private";
      joinClaimId = options && options.claimId ? String(options.claimId) : "";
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
      if (!online.roomCode || online.isHost || online.visibility === "public") return false;
      return online.joinRoom(online.roomCode, online.myName, { visibility: "private" });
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
      leaving = true;
      cancelRejoin();
      clearGrace();
      var sentLeave = false;
      if (!quiet && online.connected) sentLeave = send({ t: "leave" });
      var flushConn = sentLeave ? online.conn : null;
      var flushPeer = sentLeave ? online.peer : null;
      if (sentLeave) {
        // Beri waktu pesan leave terkirim sebelum transport dihancurkan,
        // agar pihak lain tidak menganggapnya putus jaringan.
        online.conn = null;
        online.peer = null;
        online.connected = false;
      }
      resetMatchState();
      resetReady();
      destroyTransport();
      if (sentLeave) {
        setTimer(function () {
          try { if (flushConn) flushConn.close(); } catch (e) {}
          try { if (flushPeer) flushPeer.destroy(); } catch (e) {}
        }, 400);
      }
      leaving = false;
      online.phase = "idle";
      online.visibility = "private";
      joinClaimId = "";
      online.roomCode = "";
      online.opponentName = "";
      online.connected = false;
      if (hadRoom && !quiet) emit({ type: "left", visibility: online.visibility });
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
        visibility: online.visibility,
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
    "mp-public-room-box", "btn-mp-refresh-public", "mp-public-status", "mp-public-list",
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
  var activeMpTab = "public";
  var publicRooms = [];
  var publicRoomsLoaded = false;
  var directorySocket = null;
  var directoryPollTimer = null;
  var directoryHost = null; // {roomId, hostToken, heartbeatTimer}
  var pendingPublicClaim = null; // {roomId, claimId}
  var publishingPublicRoom = false;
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
    verifyPublicClaim: function (claimId) {
      if (!directoryHost || !claimId) return Promise.resolve(false);
      return directoryFetch("/rooms/" + encodeURIComponent(directoryHost.roomId) + "/verify-claim", {
        hostToken: directoryHost.hostToken,
        claimId: claimId
      }).then(function () { return true; }).catch(function () { return false; });
    },
    onEvent: handleOnlineEvent
  });

  function setStatus(message, isError) {
    if (!els["mp-status"]) return;
    els["mp-status"].textContent = message || "";
    els["mp-status"].classList.toggle("is-error", Boolean(isError));
  }


  function directoryUrl() {
    return String(global.KOSFLY_ROOM_DIRECTORY_URL || "").trim().replace(/\/+$/, "");
  }

  function deviceToken() {
    var key = "kosfly-device-token";
    try {
      var existing = global.localStorage && global.localStorage.getItem(key);
      if (existing) return existing;
      var bytes = new Uint8Array(24);
      if (global.crypto && global.crypto.getRandomValues) global.crypto.getRandomValues(bytes);
      else for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
      var token = Array.from(bytes).map(function (byte) {
        return byte.toString(16).padStart(2, "0");
      }).join("");
      if (global.localStorage) global.localStorage.setItem(key, token);
      return token;
    } catch (e) {
      return "device-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
  }

  function directoryFetch(path, body, keepalive) {
    var base = directoryUrl();
    if (!base) {
      var missing = new Error("Room publik belum aktif. Backend direktori belum dideploy.");
      missing.code = "DIRECTORY_NOT_CONFIGURED";
      return Promise.reject(missing);
    }
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 8000) : null;
    return fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive: Boolean(keepalive),
      signal: controller ? controller.signal : undefined
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok) {
          var error = new Error(
            data && data.error && data.error.message
              ? data.error.message
              : "Direktori room publik tidak dapat dihubungi."
          );
          error.code = data && data.error && data.error.code;
          error.status = response.status;
          throw error;
        }
        return data;
      });
    }).finally(function () {
      if (timer) clearTimeout(timer);
    });
  }

  function setPublicStatus(message, isError) {
    if (!els["mp-public-status"]) return;
    els["mp-public-status"].textContent = message || "";
    els["mp-public-status"].classList.toggle("is-error", Boolean(isError));
  }

  function settingLabel(settings) {
    var direction = settings.direction === "en-id" ? "Ke Indonesia" : "Ke Inggris";
    var level = settings.level === 3 ? "Akademik" : (settings.level === 2 ? "Menengah" : "Dasar");
    var mode = settings.mode === "tanpa" ? "Tanpa Terjemahan" : "Dengan Terjemahan";
    return direction + " · " + level + " · " + mode + " · " + settings.durationSec + " detik";
  }

  function ageLabel(room) {
    var age = Math.max(0, Number(room.ageSec) || 0);
    if (age < 5) return "baru saja";
    if (age < 60) return age + " detik lalu";
    return Math.floor(age / 60) + " menit lalu";
  }

  function renderPublicRooms() {
    var list = els["mp-public-list"];
    if (!list) return;
    list.textContent = "";
    if (!directoryUrl()) {
      setPublicStatus("Room publik belum aktif. Backend direktori belum dideploy. Room privat tetap dapat digunakan.", true);
      return;
    }
    if (!publicRoomsLoaded) {
      setPublicStatus("Memuat room publik…");
      return;
    }
    if (!publicRooms.length) {
      setPublicStatus("Belum ada room publik yang menunggu. Buat room publik atau bagikan room privat.");
      return;
    }
    setPublicStatus(publicRooms.length + " room publik sedang menunggu lawan.");
    publicRooms.forEach(function (room) {
      var card = document.createElement("article");
      card.className = "mp-public-card";
      var text = document.createElement("div");
      text.className = "mp-public-card-text";
      var title = document.createElement("b");
      title.textContent = room.hostName || "Pemain";
      var detail = document.createElement("span");
      detail.textContent = settingLabel(sanitizeSettings(room.settings));
      var age = document.createElement("small");
      age.textContent = "Menunggu · " + ageLabel(room);
      text.append(title, detail, age);
      var button = document.createElement("button");
      button.type = "button";
      button.className = "again mp-public-join";
      button.textContent = "Gabung";
      button.disabled = online.phase !== "idle";
      button.addEventListener("click", function () { joinPublicRoom(room); });
      card.append(text, button);
      list.appendChild(card);
    });
  }

  function refreshPublicRooms() {
    if (!directoryUrl()) {
      publicRooms = [];
      publicRoomsLoaded = false;
      renderPublicRooms();
      return Promise.resolve([]);
    }
    return directoryFetch("/rooms").then(function (data) {
      publicRooms = Array.isArray(data.rooms) ? data.rooms : [];
      publicRoomsLoaded = true;
      renderPublicRooms();
      return publicRooms;
    }).catch(function (error) {
      publicRoomsLoaded = true;
      publicRooms = [];
      renderPublicRooms();
      setPublicStatus(error.message || "Room publik tidak dapat dimuat.", true);
      return [];
    });
  }

  function stopDirectoryFeed() {
    if (directoryPollTimer !== null) clearInterval(directoryPollTimer);
    directoryPollTimer = null;
    if (directorySocket) {
      try { directorySocket.close(); } catch (e) {}
      directorySocket = null;
    }
  }

  function startDirectoryFeed() {
    if (!panelOpen || activeMpTab !== "public" || online.phase !== "idle" || !directoryUrl()) return;
    if (directorySocket || directoryPollTimer !== null) return;
    refreshPublicRooms();
    if (typeof WebSocket === "undefined") {
      directoryPollTimer = setInterval(function () {
        if (panelOpen && document.visibilityState === "visible") refreshPublicRooms();
      }, 15000);
      return;
    }
    try {
      var wsUrl = directoryUrl().replace(/^http:/, "ws:").replace(/^https:/, "wss:") + "/ws";
      directorySocket = new WebSocket(wsUrl);
      directorySocket.addEventListener("message", function (event) {
        try {
          var data = JSON.parse(event.data);
          if (data.type === "rooms" && Array.isArray(data.rooms)) {
            publicRooms = data.rooms;
            publicRoomsLoaded = true;
            renderPublicRooms();
          }
        } catch (e) {}
      });
      directorySocket.addEventListener("close", function () {
        directorySocket = null;
        if (panelOpen && activeMpTab === "public" && online.phase === "idle" && directoryPollTimer === null) {
          directoryPollTimer = setInterval(function () {
            if (panelOpen && document.visibilityState === "visible") refreshPublicRooms();
          }, 15000);
        }
      });
      directorySocket.addEventListener("error", function () {
        try { directorySocket.close(); } catch (e) {}
      });
    } catch (e) {
      directorySocket = null;
      directoryPollTimer = setInterval(function () {
        if (panelOpen && document.visibilityState === "visible") refreshPublicRooms();
      }, 15000);
    }
  }

  function heartbeatDirectory(status) {
    if (!directoryHost) return Promise.resolve(false);
    return directoryFetch("/rooms/" + encodeURIComponent(directoryHost.roomId) + "/heartbeat", {
      hostToken: directoryHost.hostToken,
      hostName: online.myName,
      settings: online.settings,
      status: status || (online.phase === "waiting" ? "waiting" : online.phase)
    }).then(function () { return true; }).catch(function () { return false; });
  }

  function closeDirectoryRoom(keepalive) {
    if (!directoryHost) return Promise.resolve(false);
    var host = directoryHost;
    directoryHost = null;
    if (host.heartbeatTimer) clearInterval(host.heartbeatTimer);
    return directoryFetch("/rooms/" + encodeURIComponent(host.roomId) + "/close", {
      hostToken: host.hostToken
    }, keepalive).then(function () { return true; }).catch(function () { return false; });
  }

  function publishPublicRoom() {
    if (online.visibility !== "public" || !online.isHost || online.phase !== "waiting") return;
    if (directoryHost || publishingPublicRoom) return;
    publishingPublicRoom = true;
    setStatus("Mendaftarkan room publik…");
    directoryFetch("/rooms", {
      code: online.roomCode,
      hostName: online.myName,
      settings: online.settings,
      deviceToken: deviceToken()
    }).then(function (data) {
      publishingPublicRoom = false;
      if (online.phase !== "waiting" || online.visibility !== "public") {
        return directoryFetch("/rooms/" + encodeURIComponent(data.room.roomId) + "/close", {
          hostToken: data.hostToken
        }).catch(function () {});
      }
      directoryHost = {
        roomId: data.room.roomId,
        hostToken: data.hostToken,
        heartbeatTimer: setInterval(function () { heartbeatDirectory(); }, 15000)
      };
      setStatus("Room publik terdaftar. Menunggu lawan bergabung.");
      renderPanel();
    }).catch(function (error) {
      publishingPublicRoom = false;
      setStatus(error.message || "Room publik gagal didaftarkan.", true);
      online.leave(true);
      app.setLobbyLocked(false);
      renderPanel();
    });
  }

  function releasePendingClaim() {
    if (!pendingPublicClaim) return Promise.resolve(false);
    var claim = pendingPublicClaim;
    pendingPublicClaim = null;
    return directoryFetch("/rooms/" + encodeURIComponent(claim.roomId) + "/release", {
      claimId: claim.claimId
    }).then(function () { return true; }).catch(function () { return false; });
  }

  function joinPublicRoom(room) {
    if (online.phase !== "idle") return;
    var name = cleanName(els["mp-name"].value, "");
    if (name.length < 2) {
      setStatus("Isi nama pemain minimal 2 karakter sebelum bergabung.", true);
      els["mp-name"].focus({ preventScroll: true });
      return;
    }
    setStatus("Memesan kursi di room " + room.hostName + "…");
    directoryFetch("/rooms/" + encodeURIComponent(room.roomId) + "/claim", {
      deviceToken: deviceToken()
    }).then(function (data) {
      pendingPublicClaim = { roomId: data.roomId, claimId: data.claimId };
      lastJoinCode = "";
      stopDirectoryFeed();
      if (!online.joinRoom(data.code, name, { visibility: "public", claimId: data.claimId })) {
        releasePendingClaim();
      }
      renderPanel();
    }).catch(function (error) {
      setStatus(error.message || "Room publik tidak dapat dimasuki.", true);
      refreshPublicRooms();
    });
  }

  function openPanel() {
    if (online.phase === "idle") online.settings = sanitizeSettings(app.getSoloSettings());
    panelOpen = true;
    els["multiplayer-backdrop"].hidden = false;
    els["multiplayer-panel"].hidden = false;
    els["btn-multiplayer"].setAttribute("aria-expanded", "true");
    renderPanel();
    startDirectoryFeed();
    if (els["mp-name"] && online.phase === "idle") els["mp-name"].focus({ preventScroll: true });
  }

  function closePanel() {
    panelOpen = false;
    stopDirectoryFeed();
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
    document.querySelectorAll("[data-mp-tab]").forEach(function (tab) {
      var selected = tab.getAttribute("data-mp-tab") === activeMpTab;
      tab.classList.toggle("active", selected);
      tab.setAttribute("aria-selected", selected ? "true" : "false");
      tab.disabled = inRoom;
    });
    document.querySelectorAll("[data-mp-panel]").forEach(function (panel) {
      panel.hidden = inRoom || panel.getAttribute("data-mp-panel") !== activeMpTab;
    });
    var settingsBox = document.querySelector(".mp-settings");
    if (settingsBox) settingsBox.hidden = !(inRoom || activeMpTab === "create");
    var settingsNote = document.querySelector(".mp-settings-note");
    if (settingsNote) settingsNote.hidden = !(inRoom || activeMpTab === "create");
    els["mp-public-room-box"].hidden = !(inRoom && state.isHost && state.visibility === "public");
    els["mp-room-box"].hidden = !(state.roomCode && state.visibility === "private");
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
    els["btn-mp-retry"].hidden = !(lastJoinCode && state.phase === "idle" && state.visibility !== "public");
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
      stopDirectoryFeed();
      if (event.visibility === "public") publishPublicRoom();
      else setStatus("Room privat dibuat. Bagikan kode atau tautan undangan kepada lawan.");
      app.setLobbyLocked(true);
    } else if (event.type === "connected") {
      setStatus(online.isHost ? "Lawan terhubung. Menunggu nama lawan." : "Terhubung ke host.");
      app.setLobbyLocked(true);
    } else if (event.type === "opponent-joined") {
      heartbeatDirectory("lobby");
      setStatus(event.opponentName + " bergabung. Atur lomba, lalu kedua pemain menekan Siap.");
    } else if (event.type === "joined") {
      pendingPublicClaim = null;
      setStatus("Berhasil bergabung. Host menentukan pengaturan lomba.");
      app.applySettings(event.settings);
      app.setLobbyLocked(true);
    } else if (event.type === "state") {
      app.applySettings(event.settings);
      if (event.phase !== "idle") app.setLobbyLocked(true);
    } else if (event.type === "race-start") {
      closeDirectoryRoom(false);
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
    } else if (event.type === "opponent-disconnected") {
      // Deadline lokal digeser sementara agar lomba tidak selesai
      // sepihak selama tenggang; race-resync menetapkan nilai persis.
      raceEndsAtLocal = Date.now() + (event.graceMs || 30000) + 5000;
      if (typeof app.extendRace === "function") app.extendRace(raceEndsAtLocal);
      setStatus("Lawan terputus. Menunggu lawan menyambung kembali.", true);
    } else if (event.type === "rejoining") {
      if (event.attempt === 1) {
        raceEndsAtLocal = Date.now() + 40000;
        if (typeof app.extendRace === "function") app.extendRace(raceEndsAtLocal);
      }
      setStatus("Koneksi terputus. Mencoba menyambung kembali (percobaan " +
        event.attempt + " dari " + event.maxAttempts + ").", true);
    } else if (event.type === "rejoined" || event.type === "opponent-rejoined") {
      setStatus("Tersambung kembali. Lomba dilanjutkan.");
    } else if (event.type === "race-resync") {
      raceEndsAtLocal = event.endsAtLocal;
      if (typeof app.extendRace === "function") app.extendRace(event.endsAtLocal);
      if (event.opponentProgress) opponentStats = event.opponentProgress;
      renderBars();
      updateHudClock(Date.now());
      startHudClock();
      setStatus("Tersambung kembali. Lomba dilanjutkan.");
    } else if (event.type === "rejoin-failed") {
      if (event.roomCode) lastJoinCode = event.roomCode;
      releasePendingClaim();
      leaveRoomToSolo(event.message);
      openPanel();
    } else if (event.type === "opponent-left") {
      leaveRoomToSolo(event.message + " Room masih terbuka untuk lawan lain.");
      if (online.visibility === "public") {
        closeDirectoryRoom(false).then(function () { publishPublicRoom(); });
      }
      openPanel();
    } else if (event.type === "host-left") {
      if (event.roomCode) lastJoinCode = event.roomCode;
      releasePendingClaim();
      leaveRoomToSolo(event.message);
      openPanel();
    } else if (event.type === "left") {
      closeDirectoryRoom(false);
      releasePendingClaim();
      leaveRoomToSolo("Anda keluar dari room.");
    } else if (event.type === "pending-guest-left" || event.type === "pending-guest-timeout") {
      if (event.visibility === "public") heartbeatDirectory("waiting");
      setStatus("Calon lawan terputus. Room kembali menunggu.");
    } else if (event.type === "public-claim-rejected") {
      heartbeatDirectory("waiting");
      setStatus("Reservasi calon lawan tidak valid. Room kembali menunggu.", true);
    } else if (event.type === "peer-disconnected") {
      setStatus("Koneksi sinyal terputus. Mencoba menyambung kembali.", true);
    } else if (event.type === "peer-reconnected") {
      setStatus("Koneksi sinyal tersambung kembali.");
    } else if (event.type === "error") {
      if (event.visibility === "public") releasePendingClaim();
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

  document.querySelectorAll("[data-mp-tab]").forEach(function (tab) {
    tab.addEventListener("click", function () {
      activeMpTab = tab.getAttribute("data-mp-tab") || "public";
      if (activeMpTab === "public") startDirectoryFeed();
      else stopDirectoryFeed();
      renderPanel();
    });
  });
  document.querySelectorAll('input[name="mp-visibility"]').forEach(function (radio) {
    radio.addEventListener("change", function () {
      els["btn-mp-create"].textContent = radio.value === "public" && radio.checked
        ? "Buat Room Publik"
        : "Buat Room Privat";
    });
  });
  if (els["btn-mp-refresh-public"]) {
    els["btn-mp-refresh-public"].addEventListener("click", refreshPublicRooms);
  }

  els["btn-mp-create"].addEventListener("click", function () {
    lastJoinCode = "";
    var visibilityInput = document.querySelector('input[name="mp-visibility"]:checked');
    var visibility = visibilityInput && visibilityInput.value === "public" ? "public" : "private";
    if (visibility === "public") {
      if (!directoryUrl()) {
        setStatus("Room publik belum aktif. Backend direktori belum dideploy. Room privat tetap dapat digunakan.", true);
        return;
      }
      if (cleanName(els["mp-name"].value, "").length < 2) {
        setStatus("Isi nama pemain minimal 2 karakter untuk room publik.", true);
        els["mp-name"].focus({ preventScroll: true });
        return;
      }
    }
    var settings = currentFormSettings();
    app.applySettings(settings);
    stopDirectoryFeed();
    online.createRoom(els["mp-name"].value, settings, { visibility: visibility });
    renderPanel();
  });

  function joinFromForm() {
    var code = cleanCode(els["mp-join-code"].value);
    lastJoinCode = code;
    online.joinRoom(code, els["mp-name"].value, { visibility: "private" });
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
      heartbeatDirectory();
      renderPanel();
    });
  });

  els["btn-mp-ready"].addEventListener("click", function () {
    online.setReady(!online.myReady);
    renderPanel();
  });
  els["btn-mp-leave"].addEventListener("click", function () {
    closeDirectoryRoom(false);
    releasePendingClaim();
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
    closeDirectoryRoom(false);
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
    if (document.visibilityState === "visible") startDirectoryFeed();
  });
  global.addEventListener("beforeunload", function () {
    closeDirectoryRoom(true);
    if (pendingPublicClaim && directoryUrl()) {
      directoryFetch("/rooms/" + encodeURIComponent(pendingPublicClaim.roomId) + "/release", {
        claimId: pendingPublicClaim.claimId
      }, true).catch(function () {});
    }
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
    activeMpTab = "code";
    setStatus("Kode undangan terisi. Isi nama Anda, lalu tekan Gabung Room.");
    openPanel();
  }

  global.KosFlyMultiplayer = online;
})(typeof window !== "undefined" ? window : globalThis);
