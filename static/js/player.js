/* إسلام في الأحياء — مشغل الدرس وتتبع وقت المشاهدة */
(function () {
  "use strict";

  /* رابط الفيديو لا يُكتب في كود الصفحة: يُطلب من الخادم بعد التحقق من الجلسة ويُحفظ في متغير فقط. */
  var holder = document.querySelector("[data-player]");
  if (!holder) return;
  var SOURCE = "";

  function run() {
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var shell = $("[data-player]");
  if (!shell) return;

  var lessonId = Number(shell.getAttribute("data-lesson") || 0);
  var kind = shell.getAttribute("data-kind") || "none";
  var startAt = Math.max(0, Number(shell.getAttribute("data-start") || 0));
  var declaredDuration = Math.max(0, Number(shell.getAttribute("data-duration") || 0));
  var video = $("#lesson-video", shell);
  var cover = $("[data-player-cover]", shell);
  var controls = $("[data-controls]", shell);

  function toast(message, tone) {
    if (typeof window.toast === "function") window.toast(message, tone);
  }

  function clock(seconds) {
    seconds = Math.max(0, Math.floor(seconds || 0));
    var hours = Math.floor(seconds / 3600);
    var mins = Math.floor((seconds % 3600) / 60);
    var secs = seconds % 60;
    if (hours) return hours + ":" + String(mins).padStart(2, "0") + ":" + String(secs).padStart(2, "0");
    return mins + ":" + String(secs).padStart(2, "0");
  }

  function setRing(percent) {
    percent = Math.max(0, Math.min(100, Math.round(percent || 0)));
    shell.setAttribute("data-percent", percent);
    $$("[data-lesson-ring], [data-side-ring]").forEach(function (ring) {
      ring.style.setProperty("--p", percent);
      ring.style.background = "conic-gradient(var(--accent) calc(" + percent + "% * 1), var(--bg-soft) 0)";
    });
    $$("[data-ring-label], [data-side-label]").forEach(function (label) {
      label.textContent = percent + "%";
    });
    var sideText = $("[data-side-text]");
    if (sideText && percent >= 100) sideText.textContent = "أكملت هذا الدرس، أحسنت!";
    var metaState = $(".lesson-meta span:last-child");
    if (metaState) {
      metaState.innerHTML = window.ico("eye") + " " + (percent >= 100 ? "مكتمل" : percent ? "قيد المشاهدة" : "لم يبدأ");
    }
  }

  /* إطار معزول: بلا allow-popups ولا allow-top-navigation، فلا يستطيع المصدر
     فتح نافذة أو تبويب أو نقل الطالب خارج التطبيق. */
  function createFrame(src) {
    var frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-presentation");
    frame.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    frame.allow = "autoplay; fullscreen; encrypted-media";
    frame.setAttribute("allowfullscreen", "");
    frame.title = "مشغّل الفيديو";
    frame.src = src;
    return frame;
  }

  function loadScript(src, ready, failed) {
    var script = document.createElement("script");
    script.src = src;
    script.onload = ready;
    script.onerror = failed;
    document.head.appendChild(script);
  }

  /* ── يوتيوب وفيميو بأزرار المشغّل نفسه ──
     كائن يتصرف مثل عنصر <video> فيعمل معه التحكم وتتبع المشاهدة دون تغيير. */
  function remotePlayer() {
    var listeners = {};
    var state = { time: startAt > 3 ? startAt : 0, duration: 0, playing: false, ended: false, muted: false, rate: 1 };
    var api = null;          /* أوامر المزوّد بعد جاهزيته */
    var wantsPlay = false;
    var tapTimer = null;
    var hasMeta = false;

    function emit(name) { (listeners[name] || []).forEach(function (fn) { fn(); }); }

    /* بعض الأجهزة ترفض التشغيل البرمجي: نسمح بلمسة مباشرة على الإطار المعزول */
    function allowTap() {
      shell.classList.add("needs-tap");
      if (cover) cover.classList.add("is-hidden");
    }

    function setPlaying(playing) {
      if (playing) {
        clearTimeout(tapTimer);
        wantsPlay = false;
        shell.classList.remove("needs-tap");
      }
      if (state.playing === playing) return;
      state.playing = playing;
      if (playing) state.ended = false;
      emit(playing ? "play" : "pause");
    }

    function finish() {
      state.playing = false;
      state.ended = true;
      emit("ended");
      if (cover) cover.classList.remove("is-hidden"); /* يحجب اقتراحات المصدر بعد النهاية */
    }

    function progress(time, duration) {
      if (duration > 0) state.duration = duration;
      if (state.duration && !hasMeta) { hasMeta = true; emit("loadedmetadata"); }
      if (typeof time === "number") { state.time = time; emit("timeupdate"); }
    }

    function ready(commands) {
      api = commands;
      if (state.muted) api.mute(true);
      if (state.rate !== 1) api.rate(state.rate);
      if (wantsPlay) api.play();
    }

    function failed() {
      toast("تعذّر تحميل أزرار التحكم. اضغط على الفيديو لتشغيله.", "error");
      allowTap();
    }

    var media = {
      get paused() { return !state.playing; },
      get ended() { return state.ended; },
      get duration() { return state.duration; },
      get currentTime() { return state.time; },
      set currentTime(value) {
        state.time = value;
        state.ended = false;
        if (!api) return;
        emit("seeking");
        api.seek(value);
        setTimeout(function () { emit("seeked"); }, 350);
      },
      get muted() { return state.muted; },
      set muted(value) { state.muted = !!value; if (api) api.mute(state.muted); emit("volumechange"); },
      volume: 1,
      set playbackRate(value) { state.rate = value; if (api) api.rate(value); },
      preload: "",
      src: "",
      play: function () {
        wantsPlay = true;
        if (cover) cover.classList.add("is-hidden");
        if (api) api.play();
        clearTimeout(tapTimer);
        tapTimer = setTimeout(function () { if (!state.playing) allowTap(); }, 3500);
      },
      pause: function () { wantsPlay = false; clearTimeout(tapTimer); if (api) api.pause(); },
      addEventListener: function (name, fn) { (listeners[name] = listeners[name] || []).push(fn); },
      setAttribute: function () {},
      removeAttribute: function () {},
      getAttribute: function () { return SOURCE; }
    };

    var base = SOURCE;
    var join = base.indexOf("?") > -1 ? "&" : "?";
    var frame;

    if (kind === "youtube") {
      frame = createFrame(base + join + "enablejsapi=1&controls=0&disablekb=1&fs=0&iv_load_policy=3&playsinline=1" +
        "&origin=" + encodeURIComponent(location.origin) + (startAt > 3 ? "&start=" + Math.floor(startAt) : ""));
    } else {
      frame = createFrame(base + join + "controls=0&title=0&byline=0&portrait=0&keyboard=0&pip=0&playsinline=1");
    }
    $("[data-embed]", shell).appendChild(frame);

    if (kind === "youtube") {
      window.onYouTubeIframeAPIReady = function () {
        var player = new window.YT.Player(frame, {
          events: {
            onReady: function () {
              progress(null, player.getDuration());
              ready({
                play: function () { player.playVideo(); },
                pause: function () { player.pauseVideo(); },
                seek: function (s) { player.seekTo(s, true); },
                mute: function (on) { if (on) player.mute(); else player.unMute(); },
                rate: function (r) { player.setPlaybackRate(r); }
              });
              var started = false;
              setInterval(function () {
                var status = player.getPlayerState();
                if (status === 1) started = true;
                progress(started && !state.ended ? player.getCurrentTime() : null, player.getDuration());
              }, 300);
            },
            onStateChange: function (event) {
              if (event.data === 1) setPlaying(true);
              else if (event.data === 2) setPlaying(false);
              else if (event.data === 0) finish();
            },
            onError: function () { toast("تعذّر تشغيل هذا الفيديو. أبلغ المعلم.", "error"); }
          }
        });
      };
      loadScript("https://www.youtube.com/iframe_api", function () {}, failed);
    } else {
      loadScript("https://player.vimeo.com/api/player.js", function () {
        var player = new window.Vimeo.Player(frame);
        player.on("play", function () { setPlaying(true); });
        player.on("pause", function () { setPlaying(false); });
        player.on("ended", finish);
        player.on("timeupdate", function (data) { progress(data.seconds, data.duration); });
        player.ready().then(function () {
          ready({
            play: function () { player.play().catch(allowTap); },
            pause: function () { player.pause(); },
            seek: function (s) { player.setCurrentTime(s); },
            mute: function (on) { player.setMuted(on); },
            rate: function (r) { player.setPlaybackRate(r).catch(function () {}); }
          });
          player.getDuration().then(function (d) { progress(null, d); });
          if (startAt > 3) player.setCurrentTime(startAt).then(function () { return player.pause(); });
        }).catch(failed);
      }, failed);
    }
    return media;
  }

  /* ── إطارات بلا واجهة تحكم برمجية: درايف، ديلي موشن، Bunny وغيرها ── */
  function embedPlayer() {
    var embedBox = $("[data-embed]", shell);
    var embedTimer = null;
    var embedSeconds = 0;
    var embedSent = 0;
    var embedPending = 0;
    var embedStarted = false;
    var embedCompleted = false;

    function embedFlush(beacon, completed) {
      var delta = embedSeconds - embedSent;
      if (!delta && !completed) return;
      embedSent = embedSeconds;
      postWatch({
        lesson_id: lessonId,
        position: embedSent,
        delta: delta,
        completed: !!completed,
      }, !!beacon);
      if (completed) {
        embedCompleted = true;
        markCompleteUi();
      }
    }

    function embedTick() {
      if (document.hidden || !embedStarted || embedCompleted) return;
      embedSeconds += 1;
      embedPending += 1;
      setRing(declaredDuration ? Math.min(100, Math.round(embedSeconds / declaredDuration * 100)) : 0);
      if (embedPending >= 60) {
        embedPending = 0;
        embedFlush(false, false);
      }
      if (declaredDuration && embedSeconds >= Math.round(declaredDuration * 0.98)) embedFlush(false, true);
    }

    function loadEmbed() {
      if (embedStarted) return;
      var src = SOURCE;
      if (!src) {
        toast("رابط الفيديو غير صحيح.", "error");
        return;
      }
      embedStarted = true;
      if (embedBox) {
        embedBox.appendChild(createFrame(src + (src.indexOf("?") > -1 ? "&" : "?") + "autoplay=1"));
      }
      if (cover) cover.classList.add("is-hidden");
      if (embedTimer) clearInterval(embedTimer);
      embedTimer = setInterval(embedTick, 1000);
    }

    if (cover) {
      cover.addEventListener("click", loadEmbed);
      var startBtn = $("[data-player-start]", cover);
      if (startBtn) startBtn.addEventListener("click", function (event) {
        event.stopPropagation();
        loadEmbed();
      });
    }
    window.addEventListener("pagehide", function () { embedFlush(true, embedCompleted); });
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) embedFlush(true, embedCompleted);
    });

    setRing(Number(shell.getAttribute("data-percent") || 0));
    return;
  }

  shell.addEventListener("contextmenu", function (event) { event.preventDefault(); });

  if (kind === "iframe") {
    embedPlayer();
    return;
  }

  var remote = kind === "youtube" || kind === "vimeo";
  if (remote) video = remotePlayer();
  else if (kind !== "file" || !video) return;

  var pending = 0;
  var sentCompleted = false;
  var lastSavedPosition = startAt;
  var isSeeking = false;
  var idleTimer = null;
  var heartbeat = null;
  var restoring = startAt > 3 && !remote; /* المزوّدون البعيدون يستأنفون بأنفسهم */

  function currentDuration() {
    var value = video.duration;
    if (!isFinite(value) || value <= 0) value = declaredDuration;
    return value || 0;
  }

  function currentPercent() {
    if (sentCompleted) return 100;
    var duration = currentDuration();
    if (!duration) return 0;
    return Math.min(99, Math.round((video.currentTime || 0) / duration * 100));
  }

  function paintProgress() {
    var duration = currentDuration();
    var position = video.currentTime || 0;
    var percent = duration ? Math.min(100, position / duration * 100) : 0;
    var fill = $("[data-progress]", shell);
    if (fill) fill.style.width = percent.toFixed(2) + "%";
    var time = $("[data-time]", shell);
    if (time) time.textContent = clock(position) + " / " + clock(duration || declaredDuration);
  }

  function paintPlay() {
    var btn = $("[data-play]", shell);
    if (btn) window.setIcon(btn, video.paused ? "player-play" : "player-pause");
  }

  function paintMute() {
    var muted = video.muted || video.volume === 0;
    var btn = $("[data-mute]", shell);
    if (btn) window.setIcon(btn, muted ? "volume-off" : "volume");
    if (btn) btn.setAttribute("aria-label", muted ? "تشغيل الصوت" : "كتم الصوت");
  }

  function postWatch(payload, beacon) {
    if (!lessonId) return;
    var body = JSON.stringify(payload);
    if (beacon && navigator.sendBeacon) {
      try {
        navigator.sendBeacon("/api/watch", new Blob([body], { type: "application/json" }));
        return;
      } catch (e) { /* fall back to fetch */ }
    }
    fetch("/api/watch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body,
      keepalive: !!beacon,
    }).then(function (res) {
      if (res.status === 401) { try { video.pause(); } catch (e) {} window.location.href = "/login"; return null; }
      return res.json();
    }).then(function (data) {
      if (!data || !data.ok) return;
      if (typeof data.percent === "number") setRing(data.percent);
    }).catch(function () { /* ignore intermittent network errors */ });
  }

  function flush(beacon, completed) {
    var position = Math.round(isFinite(video.currentTime) ? video.currentTime : 0);
    var delta = Math.round(pending);
    if (!delta && !completed && position === lastSavedPosition) return;
    pending = 0;
    lastSavedPosition = position;
    postWatch({
      lesson_id: lessonId,
      position: position,
      delta: delta,
      completed: !!completed,
    }, !!beacon);
    if (completed) {
      sentCompleted = true;
      markCompleteUi();
    }
  }

  function markCompleteUi() {
    setRing(100);
    var btn = $("[data-complete-lesson]");
    if (btn) {
      btn.innerHTML = window.ico("circle-check") + " تم إكمال الدرس";
      btn.classList.remove("btn--primary");
      btn.classList.add("btn--soft");
    }
  }

  function tickWatch() {
    if (video.paused || video.ended || isSeeking) return;
    pending += 1;
    if (pending >= 60) flush(false, false);
  }

  function startHeartbeat() {
    if (heartbeat) return;
    heartbeat = setInterval(tickWatch, 1000);
  }

  function stopHeartbeat() {
    clearInterval(heartbeat);
    heartbeat = null;
  }

  function revealControls() {
    shell.classList.remove("is-idle");
    clearTimeout(idleTimer);
    if (!video.paused) {
      idleTimer = setTimeout(function () {
        if (!video.paused) shell.classList.add("is-idle");
      }, 2800);
    }
  }

  function play() {
    var promise = video.play();
    if (promise && typeof promise.catch === "function") {
      promise.catch(function () {
        toast("تعذّر تشغيل الفيديو. تحقّق من الاتصال ثم حاول مجددًا.", "error");
        if (cover) cover.classList.remove("is-hidden");
      });
    }
  }

  /* إعداد المصدر */
  video.removeAttribute("crossorigin");
  video.setAttribute("playsinline", "");
  video.preload = "metadata";
  if (video.getAttribute("src") !== (SOURCE)) {
    video.src = SOURCE;
  }

  video.addEventListener("loadedmetadata", function () {
    if (restoring && isFinite(video.duration) && startAt > 0 && startAt < video.duration - 4) {
      try { video.currentTime = startAt; } catch (e) { /* ignore */ }
    }
    restoring = false;
    paintProgress();
    setRing(currentPercent());
  });

  video.addEventListener("timeupdate", function () {
    paintProgress();
    if (!isSeeking && Math.abs((video.currentTime || 0) - lastSavedPosition) >= 5) {
      setRing(currentPercent());
    }
  });

  video.addEventListener("play", function () {
    if (cover) cover.classList.add("is-hidden");
    startHeartbeat();
    paintPlay();
    revealControls();
  });

  video.addEventListener("pause", function () {
    stopHeartbeat();
    paintPlay();
    shell.classList.remove("is-idle");
    flush(false, false);
  });

  video.addEventListener("ended", function () {
    stopHeartbeat();
    paintPlay();
    paintProgress();
    flush(false, true);
    toast("أحسنت، أكملت مشاهدة الدرس.", "success");
  });

  video.addEventListener("seeking", function () { isSeeking = true; });
  video.addEventListener("seeked", function () {
    isSeeking = false;
    paintProgress();
    lastSavedPosition = Math.round(video.currentTime || 0);
    flush(false, false);
  });

  video.addEventListener("volumechange", paintMute);
  video.addEventListener("error", function () {
    if (cover) cover.classList.remove("is-hidden");
    toast("تعذّر تحميل الفيديو. تأكد من الرابط أو اتصال الإنترنت.", "error");
  });

  /* أزرار التحكم */
  var playBtn = $("[data-play]", shell);
  if (playBtn) playBtn.addEventListener("click", function () { video.paused ? play() : video.pause(); });

  if (cover) {
    cover.addEventListener("click", function () { play(); });
    var coverPlay = $("[data-player-start]", cover);
    if (coverPlay) coverPlay.addEventListener("click", function (event) {
      event.stopPropagation();
      play();
    });
  }

  var shield = $("[data-shield]", shell);
  if (shield) {
    shield.addEventListener("click", function () {
      if (video.paused) play();
      else video.pause();
    });
  }

  $$("[data-skip]", shell).forEach(function (btn) {
    btn.addEventListener("click", function () {
      var amount = Number(btn.getAttribute("data-skip") || 10);
      var duration = currentDuration();
      var next = (video.currentTime || 0) + amount;
      video.currentTime = Math.max(0, Math.min(duration || next, next));
      revealControls();
    });
  });

  var seek = $("[data-seek]", shell);
  if (seek) {
    var dragging = false;
    var seekTo = function (event) {
      var rect = seek.getBoundingClientRect();
      var ratio = rect.width ? (rect.right - event.clientX) / rect.width : 0;
      ratio = Math.max(0, Math.min(1, ratio));
      var duration = currentDuration();
      if (duration) {
        video.currentTime = ratio * duration;
        paintProgress();
        revealControls();
      }
    };
    seek.style.touchAction = "none";
    seek.addEventListener("pointerdown", function (event) {
      dragging = true;
      try { seek.setPointerCapture(event.pointerId); } catch (e) { /* ignore */ }
      seekTo(event);
    });
    seek.addEventListener("pointermove", function (event) { if (dragging) seekTo(event); });
    seek.addEventListener("pointerup", function () { dragging = false; });
    seek.addEventListener("pointercancel", function () { dragging = false; });
  }

  var speed = $("[data-speed]", shell);
  if (speed) {
    speed.addEventListener("change", function () {
      var value = Number(speed.value || 1);
      video.playbackRate = value > 0 ? value : 1;
      revealControls();
    });
  }

  var muteBtn = $("[data-mute]", shell);
  if (muteBtn) muteBtn.addEventListener("click", function () {
    video.muted = !video.muted;
    if (!video.muted && video.volume === 0) video.volume = 1;
    paintMute();
    revealControls();
  });

  var fullBtn = $("[data-fullscreen]", shell);
  function toggleFullscreen() {
    var active = document.fullscreenElement || document.webkitFullscreenElement;
    if (active) {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      return;
    }
    if (shell.classList.contains("is-full")) { shell.classList.remove("is-full"); return; }
    var request = shell.requestFullscreen || shell.webkitRequestFullscreen;
    /* آيفون لا يدعم ملء الشاشة للعناصر: نملأ الصفحة ونُبقي أزرارنا */
    if (!request) { shell.classList.add("is-full"); return; }
    var result = request.call(shell);
    if (result && result.catch) result.catch(function () { shell.classList.add("is-full"); });
  }
  if (fullBtn) fullBtn.addEventListener("click", toggleFullscreen);

  /* لوحة المفاتيح: مسافة للتشغيل، الأسهم للتقديم والرجوع، F وM */
  document.addEventListener("keydown", function (event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (/^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(event.target.tagName || "")) return;
    if (document.querySelector(".search-overlay.is-open, dialog[open]")) return;
    var code = event.code;
    if (code === "Space" || code === "KeyK") { if (video.paused) play(); else video.pause(); }
    else if (code === "ArrowLeft" || code === "ArrowRight") {
      /* الواجهة من اليمين لليسار: السهم الأيسر يقدّم */
      var next = (video.currentTime || 0) + (code === "ArrowLeft" ? 10 : -10);
      video.currentTime = Math.max(0, Math.min(currentDuration() || next, next));
    }
    else if (code === "KeyF") toggleFullscreen();
    else if (code === "KeyM") { video.muted = !video.muted; paintMute(); }
    else if (code === "Escape") shell.classList.remove("is-full");
    else return;
    event.preventDefault();
    revealControls();
  });

  ["mousemove", "pointerdown", "touchstart", "keydown"].forEach(function (name) {
    shell.addEventListener(name, revealControls, { passive: true });
  });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      if (!video.paused) video.pause();
      flush(true, sentCompleted);
    }
  });

  window.addEventListener("pagehide", function () {
    flush(true, sentCompleted);
  });

  window.addEventListener("beforeunload", function () {
    flush(true, sentCompleted);
  });

  paintPlay();
  paintMute();
  paintProgress();
  setRing(Number(shell.getAttribute("data-percent") || 0));
  startHeartbeat();
  }

  var lessonNo = Number(holder.getAttribute("data-lesson") || 0);
  if ((holder.getAttribute("data-kind") || "none") === "none" || !lessonNo) { run(); return; }
  fetch("/api/lesson/" + lessonNo + "/source", {
    method: "POST", credentials: "same-origin", cache: "no-store",
    headers: { "X-Requested-With": "player" }
  }).then(function (res) { return res.ok ? res.json() : { src: "" }; })
    .then(function (data) { SOURCE = (data && data.src) || ""; run(); })
    .catch(function () { run(); });
})();
