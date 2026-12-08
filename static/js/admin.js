/* إسلام في الأحياء — تفاعلات لوحة التحكم + تنقّل بدون إعادة تحميل الصفحة */
(function () {
  "use strict";

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ══ القائمة الجانبية: تحديث في المكان + حفظ موضع التمرير ═══════════ */
  var NAV_SCROLL_KEY = "ib-admin-nav-scroll";
  var NAV_GRADES_KEY = "ib-admin-nav-grades";

  function keepActiveVisible(nav) {
    var active = $("a.is-active", nav);
    if (!active) return;
    var r = active.getBoundingClientRect();
    var n = nav.getBoundingClientRect();
    if (r.top < n.top + 8) nav.scrollTop -= (n.top + 8 - r.top);
    else if (r.bottom > n.bottom - 8) nav.scrollTop += (r.bottom - (n.bottom - 8));
  }

  function syncNav(nav, newNav) {
    var olds = $$("a", nav);
    var news = $$("a", newNav);
    var same = olds.length === news.length && olds.every(function (a, i) {
      return a.getAttribute("href") === news[i].getAttribute("href");
    });
    if (!same) {
      /* تغيّرت قائمة الروابط نفسها (مثل إضافة صف): نعيد البناء مع حفظ التمرير */
      var scroll = nav.scrollTop;
      var oldGrades = $(".nav-grades", nav);
      var wasOpen = !!(oldGrades && oldGrades.open);
      nav.innerHTML = newNav.innerHTML;
      var grades = $(".nav-grades", nav);
      if (grades && wasOpen) grades.open = true;
      nav.scrollTop = scroll;
    } else {
      olds.forEach(function (a, i) {
        var b = news[i];
        if (a.className !== b.className) a.className = b.className;
        var current = b.getAttribute("aria-current");
        if (current) a.setAttribute("aria-current", current); else a.removeAttribute("aria-current");
      });
      var g = $(".nav-grades", nav);
      var ng = $(".nav-grades", newNav);
      if (g && ng && ng.open) g.open = true;
    }
    keepActiveVisible(nav);
  }

  (function persistNav() {
    var nav = $(".admin-nav");
    if (!nav) return;
    function save() {
      try { sessionStorage.setItem(NAV_SCROLL_KEY, String(Math.round(nav.scrollTop))); } catch (e) { /* ignore */ }
    }
    var pending = null;
    nav.addEventListener("scroll", function () {
      if (pending) return;
      pending = window.setTimeout(function () { pending = null; save(); }, 120);
    }, { passive: true });
    window.addEventListener("pagehide", save);
    nav.addEventListener("toggle", function (event) {
      var details = event.target;
      if (!details || !details.classList || !details.classList.contains("nav-grades")) return;
      try { sessionStorage.setItem(NAV_GRADES_KEY, details.open ? "1" : "0"); } catch (e) { /* ignore */ }
    }, true);
  })();

  /* ══ ربط عناصر الصفحة (يُستدعى عند التحميل وبعد كل تنقّل) ══════════ */
  function bind(root) {
    root = root || document;

    /* ربط اختيار المرحلة بالوحدة داخل النماذج */
    $$('select[name="stage_id"]', root).forEach(function (stageSelect) {
      var form = stageSelect.closest("form");
      var unitSelect = form && $('select[name="unit_id"]', form);
      if (!unitSelect) return;

      if (!unitSelect.__stageMap) {
        unitSelect.__stageMap = $$("option", unitSelect).map(function (option) {
          return { option: option, stage: option.getAttribute("data-stage") || "" };
        });
      }

      function sync() {
        var stage = stageSelect.value;
        var visible = 0;
        unitSelect.__stageMap.forEach(function (entry) {
          if (!entry.stage) return;
          var show = entry.stage === stage;
          entry.option.hidden = !show;
          entry.option.disabled = !show;
          if (show) visible += 1;
        });
        var selected = $("option:checked", unitSelect);
        if (selected && selected.disabled) unitSelect.value = "";
        var placeholder = unitSelect.__stageMap[0] && unitSelect.__stageMap[0].option;
        if (placeholder) placeholder.textContent = visible ? "عام — بدون وحدة" : "لا توجد وحدات لهذه المرحلة";
      }

      stageSelect.addEventListener("change", sync);
      sync();
    });

    /* عرض اسم الملف المختار في نافذة الرفع */
    $$('input[type="file"]', root).forEach(function (input) {
      input.addEventListener("change", function () {
        var label = input.closest(".field") && input.closest(".field").querySelector("[data-file-name]");
        if (!label) return;
        var file = input.files && input.files[0];
        label.textContent = file ? file.name + " · " + (file.size / 1024 / 1024).toFixed(1) + " ميجا" : "";
      });
    });

    /* ── صفحة الإعدادات: التبويبات + إظهار كلمة السر + معاينة رسالة واتساب ── */
    initSettings(root);
    initInvites(root);
    initLessonDuration(root);
  }

  /* ── تحديد مدة الفيديو تلقائيًا عند لصق الرابط في نموذج الدرس ───────── */
  var ytApiPromise = null;
  function loadYouTubeApi() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (ytApiPromise) return ytApiPromise;
    ytApiPromise = new Promise(function (resolve, reject) {
      var previous = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () { if (previous) previous(); resolve(); };
      var s = document.createElement("script");
      s.src = "https://www.youtube.com/iframe_api";
      s.onerror = function () { ytApiPromise = null; reject(new Error("youtube")); };
      document.head.appendChild(s);
    });
    return ytApiPromise;
  }

  function probeFile(src) {
    return new Promise(function (resolve, reject) {
      var video = document.createElement("video");
      var timer = setTimeout(function () { cleanup(); reject(new Error("timeout")); }, 20000);
      function cleanup() { clearTimeout(timer); video.removeAttribute("src"); video.load(); }
      video.preload = "metadata";
      video.muted = true;
      video.onloadedmetadata = function () {
        var d = video.duration;
        cleanup();
        if (isFinite(d) && d > 0) resolve(d); else reject(new Error("nometa"));
      };
      video.onerror = function () { cleanup(); reject(new Error("error")); };
      video.src = src;
    });
  }

  function probeYouTube(src) {
    var match = /\/embed\/([\w-]{6,})/.exec(src || "");
    if (!match) return Promise.reject(new Error("id"));
    return loadYouTubeApi().then(function () {
      return new Promise(function (resolve, reject) {
        var holder = document.createElement("div");
        holder.setAttribute("aria-hidden", "true");
        holder.style.cssText = "position:fixed;left:-9999px;top:0;width:200px;height:120px;overflow:hidden;pointer-events:none";
        var inner = document.createElement("div");
        holder.appendChild(inner);
        document.body.appendChild(holder);
        var player = null;
        var poll = null;
        var timer = setTimeout(function () { done(null); }, 15000);
        function done(value) {
          clearTimeout(timer);
          if (poll) clearInterval(poll);
          try { if (player && player.destroy) player.destroy(); } catch (e) { /* ignore */ }
          if (holder.parentNode) holder.parentNode.removeChild(holder);
          if (value) resolve(value); else reject(new Error("nometa"));
        }
        player = new window.YT.Player(inner, {
          videoId: match[1],
          playerVars: { controls: 0, playsinline: 1 },
          events: {
            onReady: function () {
              var tries = 0;
              poll = setInterval(function () {
                var d = player.getDuration && player.getDuration();
                tries += 1;
                if (d && d > 0) done(d);
                else if (tries > 40) done(null);
              }, 250);
            },
            onError: function () { done(null); }
          }
        });
      });
    });
  }

  function probeJson(url, pick) {
    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error("http");
      return res.json();
    }).then(function (data) {
      var d = Number(pick(data));
      if (!isFinite(d) || d <= 0) throw new Error("nometa");
      return d;
    });
  }

  function detectDuration(info) {
    var src = info && info.src || "";
    if (!info || info.kind === "none") return Promise.reject(new Error("none"));
    if (info.kind === "file") return probeFile(src);
    if (info.kind === "youtube") return probeYouTube(src);
    if (info.kind === "vimeo") {
      var vm = /video\/(\d+)/.exec(src);
      if (!vm) return Promise.reject(new Error("id"));
      return probeJson("https://vimeo.com/api/oembed.json?url=" + encodeURIComponent("https://vimeo.com/" + vm[1]),
        function (data) { return data.duration; });
    }
    var dm = /dailymotion\.com\/embed\/video\/([\w-]+)/.exec(src);
    if (dm) {
      return probeJson("https://api.dailymotion.com/video/" + dm[1] + "?fields=duration",
        function (data) { return data.duration; });
    }
    return Promise.reject(new Error("unsupported"));
  }

  function clockText(total) {
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var pad = function (n) { return (n < 10 ? "0" : "") + n; };
    return (h ? h + ":" + pad(m) : m) + ":" + pad(s);
  }

  function initLessonDuration(root) {
    var form = $("#lesson-form", root);
    if (!form || form.__durationBound) return;
    form.__durationBound = true;
    var urlInput = $('input[name="video_url"]', form);
    var minInput = $('input[name="duration_min"]', form);
    var secInput = $('input[name="duration_sec"]', form);
    var status = $("[data-duration-status]", form);
    if (!urlInput || !minInput || !secInput) return;

    function say(text, kind) {
      if (!status) return;
      status.hidden = !text;
      status.textContent = text || "";
      status.classList.toggle("is-ok", kind === "ok");
      status.classList.toggle("is-err", kind === "err");
    }

    var ticket = 0;
    function run() {
      var url = urlInput.value.trim();
      var mine = ++ticket;
      if (!url) { say(""); return; }
      say("جارٍ تحديد مدة الفيديو…", "");
      fetch("/admin/api/video-source?url=" + encodeURIComponent(url), { credentials: "same-origin" })
        .then(function (res) { if (!res.ok) throw new Error("http"); return res.json(); })
        .then(detectDuration)
        .then(function (seconds) {
          if (mine !== ticket) return;
          var total = Math.round(seconds);
          minInput.value = Math.floor(total / 60);
          secInput.value = total % 60;
          say("تم تحديد مدة الفيديو تلقائيًا: " + clockText(total), "ok");
        })
        .catch(function (err) {
          if (mine !== ticket) return;
          var unsupported = err && (err.message === "unsupported" || err.message === "none");
          say(unsupported
            ? "هذا المزوّد لا يسمح بقراءة المدة تلقائيًا، اكتبها يدويًا."
            : "تعذّر قراءة المدة تلقائيًا، اكتبها يدويًا.", "err");
        });
    }

    var timer = null;
    function schedule() { clearTimeout(timer); timer = setTimeout(run, 700); }
    urlInput.addEventListener("input", schedule);
    urlInput.addEventListener("change", schedule);
    /* عند فتح النموذج من جديد تُمسح رسالة الحالة */
    form.addEventListener("reset", function () { ticket += 1; say(""); });
    var dialog = form.closest("dialog");
    if (dialog) dialog.addEventListener("close", function () { ticket += 1; say(""); });
  }

  function initSettings(root) {
    var box = $("[data-settings]", root);
    if (!box || box.__bound) return;
    box.__bound = true;

    var tabs = $$(".settings-tab", box);
    var panels = $$(".settings-panel", box);
    var names = tabs.map(function (t) { return t.getAttribute("data-tab"); });

    function activate(name, focus) {
      if (names.indexOf(name) === -1) name = names[0];
      tabs.forEach(function (t) {
        var on = t.getAttribute("data-tab") === name;
        t.classList.toggle("is-active", on);
        t.setAttribute("aria-selected", on ? "true" : "false");
        t.tabIndex = on ? 0 : -1;
        if (on && focus) t.focus();
      });
      panels.forEach(function (p) {
        var on = p.id === "panel-" + name;
        p.hidden = !on;
        p.classList.toggle("is-active", on);
      });
      try { sessionStorage.setItem("ib-settings-tab", name); } catch (e) {}
      try { history.replaceState(history.state, "", "#" + name); } catch (e) {}
    }

    tabs.forEach(function (tab, i) {
      tab.addEventListener("click", function () { activate(tab.getAttribute("data-tab")); });
      tab.addEventListener("keydown", function (e) {
        var n = tabs.length, j = null;
        if (e.key === "ArrowDown" || e.key === "ArrowLeft") j = (i + 1) % n;
        if (e.key === "ArrowUp" || e.key === "ArrowRight") j = (i - 1 + n) % n;
        if (e.key === "Home") j = 0;
        if (e.key === "End") j = n - 1;
        if (j !== null) { e.preventDefault(); activate(names[j], true); }
      });
    });

    /* التبويب الأولي: الرابط (#security) ثم آخر تبويب استُخدم قبل الحفظ */
    var wanted = (location.hash || "").replace("#", "");
    if (names.indexOf(wanted) === -1) {
      try { wanted = sessionStorage.getItem("ib-settings-tab") || ""; } catch (e) { wanted = ""; }
    }
    activate(names.indexOf(wanted) === -1 ? names[0] : wanted);

    /* حفظ التبويب الحالي عند إرسال أي نموذج حتى يبقى بعد إعادة التحميل */
    box.addEventListener("submit", function () {
      var active = tabs.filter(function (t) { return t.classList.contains("is-active"); })[0];
      if (active) { try { sessionStorage.setItem("ib-settings-tab", active.getAttribute("data-tab")); } catch (e) {} }
    });

    /* إظهار / إخفاء كلمة السر */
    $$(".st-toggle", box).forEach(function (btn) {
      btn.addEventListener("click", function () {
        var input = document.getElementById(btn.getAttribute("data-toggle"));
        if (!input) return;
        var show = input.type === "password";
        input.type = show ? "text" : "password";
        btn.textContent = show ? "إخفاء" : "إظهار";
      });
    });

    /* قوة كلمة السر الجديدة */
    var pw = $("#f-new", box), meter = $("#pw-meter", box), label = $("#pw-label", box);
    var words = ["", "ضعيفة", "مقبولة", "جيدة", "قوية"];
    if (pw && meter && label) {
      pw.addEventListener("input", function () {
        var v = pw.value, score = 0;
        if (v.length >= 6) score++;
        if (v.length >= 10) score++;
        if (/[a-zA-Z]/.test(v) && /\d/.test(v)) score++;
        if (/[^a-zA-Z0-9]/.test(v) || (/[A-Z]/.test(v) && /[a-z]/.test(v))) score++;
        if (!v) score = 0;
        meter.setAttribute("data-level", String(score));
        label.textContent = score ? "قوة كلمة السر: " + words[score] : "";
      });
    }

    /* معاينة رسالة واتساب أثناء كتابة الرابط */
    var urlInput = $("#f-site-url-b", box), urlOut = $("#wa-url", box);
    if (urlInput && urlOut) {
      urlInput.addEventListener("input", function () {
        urlOut.textContent = urlInput.value.trim() || "https://eslamapp.pythonanywhere.com";
      });
    }
  }

  /* ══ صفحة روابط الدعوة: فلترة + بحث + تحديد + طباعة 20 في الورقة ══ */
  function initInvites(root) {
    var box = $("[data-invites]", root);
    if (!box || box.__bound) return;
    box.__bound = true;

    var perSheet = parseInt(box.getAttribute("data-per-sheet"), 10) || 20;
    var rowsAll = $$("[data-inv-row]", box);
    var chips = $$("[data-inv-filter]", box);
    var search = $("[data-inv-search]", box);
    var master = $("[data-inv-master]", box);
    var countEl = $("[data-inv-count]", box);
    var emptyEl = $("[data-inv-empty]", box);
    var bar = $("[data-inv-bar]", box);
    var selEl = $("[data-inv-selected]", box);
    var sheetsEl = $("[data-inv-sheets]", box);
    var state = { filter: "all", q: "" };

    function norm(v) {
      return String(v || "").toLowerCase().replace(/[\u064B-\u0652\u0640]/g, "")
        .replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/\s+/g, " ").trim();
    }
    rowsAll.forEach(function (r) { r.__text = norm(r.getAttribute("data-text")); });

    function checks() { return $$("[data-inv-check]", box); }
    function selectedIds() {
      return checks().filter(function (c) { return c.checked; }).map(function (c) { return c.value; });
    }

    function refreshBar() {
      var n = selectedIds().length;
      if (bar) bar.hidden = n === 0;
      if (selEl) selEl.textContent = String(n);
      if (sheetsEl) {
        var sheets = Math.ceil(n / perSheet);
        sheetsEl.textContent = n ? ("ستُطبع في " + sheets + (sheets === 1 ? " ورقة" : " ورقات") + " (" + perSheet + " في الورقة)") : "";
      }
      if (master) {
        var vis = rowsAll.filter(function (r) { return !r.hidden; });
        var on = vis.filter(function (r) { return $("[data-inv-check]", r).checked; });
        master.checked = vis.length > 0 && on.length === vis.length;
        master.indeterminate = on.length > 0 && on.length < vis.length;
      }
    }

    function apply() {
      var q = norm(state.q), shown = 0;
      rowsAll.forEach(function (r) {
        var ok = (state.filter === "all" || r.getAttribute("data-status") === state.filter) &&
                 (!q || q.split(" ").every(function (w) { return r.__text.indexOf(w) !== -1; }));
        r.hidden = !ok;
        if (ok) shown += 1;
      });
      $$("[data-inv-lesson]", box).forEach(function (l) {
        l.hidden = !$$("[data-inv-row]", l).some(function (r) { return !r.hidden; });
      });
      $$("[data-inv-unit]", box).forEach(function (u) {
        u.hidden = !$$("[data-inv-row]", u).some(function (r) { return !r.hidden; });
      });
      chips.forEach(function (chip) {
        var on = chip.getAttribute("data-inv-filter") === state.filter;
        chip.classList.toggle("is-active", on);
        chip.setAttribute("aria-pressed", on ? "true" : "false");
      });
      if (countEl) countEl.textContent = "المعروض: " + shown;
      if (emptyEl) emptyEl.hidden = shown !== 0;
      refreshBar();
    }

    chips.forEach(function (chip) {
      chip.addEventListener("click", function () { state.filter = chip.getAttribute("data-inv-filter"); apply(); });
    });
    if (search) search.addEventListener("input", function () { state.q = search.value; apply(); });

    box.addEventListener("change", function (e) {
      if (e.target.matches("[data-inv-check]")) refreshBar();
      if (e.target === master) {
        rowsAll.forEach(function (r) { if (!r.hidden) $("[data-inv-check]", r).checked = master.checked; });
        refreshBar();
      }
    });

    box.addEventListener("click", function (e) {
      var t = e.target.closest ? e.target.closest("button, a") : null;
      if (!t) return;

      /* تحديد غير المستخدمة داخل وحدة (الزر داخل summary فلا نطوي الوحدة) */
      if (t.hasAttribute("data-inv-pick-unit")) {
        e.preventDefault(); e.stopPropagation();
        var unit = t.closest("[data-inv-unit]");
        var unused = $$("[data-inv-row]", unit).filter(function (r) { return !r.hidden && r.getAttribute("data-status") === "unused"; });
        var allOn = unused.length > 0 && unused.every(function (r) { return $("[data-inv-check]", r).checked; });
        unused.forEach(function (r) { $("[data-inv-check]", r).checked = !allOn; });
        refreshBar();
        return;
      }

      /* تحديد أول N (20) دعوة غير مستخدمة ظاهرة */
      if (t.hasAttribute("data-inv-pick")) {
        var limit = parseInt(t.getAttribute("data-inv-pick"), 10) || perSheet;
        checks().forEach(function (c) { c.checked = false; });
        var n = 0;
        rowsAll.forEach(function (r) {
          if (n < limit && !r.hidden && r.getAttribute("data-status") === "unused") { $("[data-inv-check]", r).checked = true; n += 1; }
        });
        refreshBar();
        var first = checks().filter(function (c) { return c.checked; })[0];
        if (first && first.scrollIntoView) first.scrollIntoView({ block: "center", behavior: "smooth" });
        return;
      }

      if (t.hasAttribute("data-inv-clear")) {
        checks().forEach(function (c) { c.checked = false; });
        refreshBar();
        return;
      }

      if (t.hasAttribute("data-inv-print")) {
        var ids = selectedIds();
        if (!ids.length) return;
        window.open("/admin/invites/pdf?ids=" + ids.join(","), "_blank");
      }
    });

    apply();
  }

  /* نسخ الرابط (مفوَّض على المستند مرة واحدة، يعمل بعد كل تنقّل) */
  document.addEventListener("click", function (e) {
    var btn = e.target.closest && e.target.closest("[data-copy]");
    if (!btn) return;
    var text = btn.getAttribute("data-copy");
    var done = function () {
      var old = btn.innerHTML;
      btn.textContent = "تم النسخ ✓";
      window.setTimeout(function () { btn.innerHTML = old; }, 1600);
    };
    if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(text).then(done); return; }
    var ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); done(); } catch (err) {}
    ta.remove();
  });

  /* تعطيل زر الحفظ مؤقتًا لمنع الإرسال المزدوج (مفوَّض على المستند) */
  document.addEventListener("submit", function (event) {
    var form = event.target;
    if (event.defaultPrevented || !form.matches || !form.matches("form")) return;
    var button = event.submitter && event.submitter.matches('button[type="submit"]')
      ? event.submitter : form.querySelector('button[type="submit"]');
    if (!button) return;
    /* بعد التقاط بيانات النموذج، حتى لا تُفقد قيمة الزر */
    window.setTimeout(function () {
      if (button.disabled) return;
      button.disabled = true;
      button.classList.add("is-loading");
      window.setTimeout(function () {
        button.disabled = false;
        button.classList.remove("is-loading");
      }, 12000);
    }, 0);
  });

  bind(document);

  /* ══ تنقّل بدون إعادة تحميل ═════════════════════════════════════════ */
  var shell = $(".admin-shell");
  var content = $(".admin-content");
  if (!shell || !content || !window.fetch || !window.DOMParser || !window.history || !history.pushState) return;

  var BASE_SCRIPTS = /\/js\/(app|admin)\.js(\?|$)/;
  var controller = null;
  var bar = document.createElement("div");
  bar.className = "nav-progress";
  document.body.appendChild(bar);
  var barTimer = null;

  function progress(on) {
    window.clearTimeout(barTimer);
    if (on) {
      barTimer = window.setTimeout(function () {
        bar.classList.remove("is-done");
        void bar.offsetWidth;
        bar.classList.add("is-on");
      }, 90);
      content.classList.add("is-loading");
    } else {
      bar.classList.remove("is-on");
      bar.classList.add("is-done");
      content.classList.remove("is-loading");
      barTimer = window.setTimeout(function () { bar.classList.remove("is-done"); }, 320);
    }
  }

  function isDownload(url) {
    return /\.(csv|pdf|db|zip|xlsx?)$/i.test(url.pathname) || url.pathname === "/admin/backup" || url.searchParams.has("dl");
  }

  function spaUrl(href) {
    var url;
    try { url = new URL(href, location.href); } catch (e) { return null; }
    if (url.origin !== location.origin) return null;
    if (url.pathname !== "/admin" && url.pathname.indexOf("/admin/") !== 0) return null;
    if (isDownload(url)) return null;
    return url;
  }

  /* هل تحتاج الصفحة الجديدة سكربتات/أنماط إضافية؟ (مثل محرّر الاختبارات) */
  function needsFullLoad(doc) {
    var extra = $$("script[src]", doc).some(function (script) {
      return !BASE_SCRIPTS.test(script.getAttribute("src") || "");
    });
    if (extra) return true;
    if ($$("script:not([src]):not([data-sidebar])", doc.body).length) return true;
    if ((!!$(".preview-bar", doc)) !== (!!$(".preview-bar"))) return true;
    var headStyles = function (d) { return $$('head style, head link[rel="stylesheet"]', d).length; };
    return headStyles(doc) !== headStyles(document);
  }

  function swap(doc) {
    document.title = doc.title;

    var title = $("[data-page-title]");
    var newTitle = $("[data-page-title]", doc);
    if (title && newTitle) title.innerHTML = newTitle.innerHTML;

    var actions = $("[data-page-actions]");
    var newActions = $("[data-page-actions]", doc);
    if (actions && newActions) {
      actions.innerHTML = newActions.innerHTML;
      bind(actions);
      if (window.IB) window.IB.init(actions);
    }

    var newContent = $(".admin-content", doc);
    content.innerHTML = newContent.innerHTML;
    content.className = newContent.className;
    content.classList.add("is-entering");
    window.setTimeout(function () { content.classList.remove("is-entering"); }, 400);
    bind(content);
    if (window.IB) window.IB.init(content);

    /* تحديث القائمة الجانبية في مكانها: لا يُعاد بناؤها، فيبقى موضع التمرير ثابتًا */
    var nav = $(".admin-nav");
    var newNav = $(".admin-nav", doc);
    if (nav && newNav) syncNav(nav, newNav);

    /* رسائل التنبيه القادمة من الخادم */
    $$("[data-toast]", doc).forEach(function (node) {
      var span = $("span", node);
      var kind = /toast--(\w+)/.exec(node.className);
      if (span && window.toast) window.toast(span.textContent, kind ? kind[1] : "info");
    });

    /* إغلاق قائمة الجوال وإعادة التمرير للأعلى */
    var side = $("[data-admin-side]");
    var overlay = $("[data-admin-overlay]");
    if (side) side.classList.remove("is-open");
    if (overlay) overlay.classList.remove("is-open");
    window.scrollTo(0, 0);
    var heading = $("h1[data-page-title]");
    if (heading) { heading.setAttribute("tabindex", "-1"); heading.focus({ preventScroll: true }); }
  }

  function go(url, init, push) {
    if (controller) controller.abort();
    controller = new AbortController();
    var isPost = !!(init && init.method && init.method.toUpperCase() !== "GET");
    progress(true);

    var options = { credentials: "same-origin", signal: controller.signal, headers: { "X-Requested-With": "spa" } };
    if (init) Object.keys(init).forEach(function (key) { options[key] = init[key]; });

    return fetch(url, options).then(function (res) {
      var type = res.headers.get("content-type") || "";
      if (type.indexOf("text/html") === -1) {
        progress(false);
        window.location.assign(res.url || url);
        return;
      }
      return res.text().then(function (html) {
        var doc = new DOMParser().parseFromString(html, "text/html");
        var finalUrl = res.url || url;
        var inAdmin = !!$(".admin-content", doc) && !!$("[data-page-title]", doc);
        if (!inAdmin || needsFullLoad(doc)) {
          progress(false);
          if (isPost && !res.redirected && !res.ok) {
            if (window.toast) window.toast("تعذّر تنفيذ الطلب. حاول مجددًا.", "error");
            return;
          }
          window.location.assign(finalUrl);
          return;
        }
        swap(doc);
        if (push) {
          if (finalUrl === location.href) history.replaceState({ spa: 1 }, "", finalUrl);
          else history.pushState({ spa: 1 }, "", finalUrl);
        }
        progress(false);
      });
    }).catch(function (error) {
      if (error && error.name === "AbortError") return;
      progress(false);
      if (isPost) {
        if (window.toast) window.toast("تعذّر الاتصال. تحقّق من الشبكة وحاول مجددًا.", "error");
      } else {
        window.location.assign(url);
      }
    });
  }

  history.replaceState({ spa: 1 }, "", location.href);

  /* النقر على الروابط */
  document.addEventListener("click", function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var link = event.target.closest && event.target.closest("a[href]");
    if (!link || !shell.contains(link)) return;
    if ((link.target && link.target !== "_self") || link.hasAttribute("download") || link.hasAttribute("data-no-spa")) return;
    var url = spaUrl(link.getAttribute("href"));
    if (!url) return;
    if (url.pathname === location.pathname && url.search === location.search && url.hash) return;
    event.preventDefault();
    go(url.href, null, true);
  });

  /* إرسال النماذج */
  document.addEventListener("submit", function (event) {
    var form = event.target;
    if (event.defaultPrevented || !form.matches || !form.matches("form") || !shell.contains(form)) return;
    if (form.hasAttribute("data-no-spa") || (form.target && form.target !== "_self")) return;
    var submitter = event.submitter;
    if (submitter && (submitter.hasAttribute("formaction") || submitter.hasAttribute("formmethod") || submitter.hasAttribute("formtarget"))) return;

    var method = (form.getAttribute("method") || "get").toUpperCase();
    if (method === "DIALOG") return;
    var url = spaUrl(form.getAttribute("action") || location.pathname + location.search);
    if (!url) return;

    var data;
    try { data = submitter ? new FormData(form, submitter) : new FormData(form); } catch (e) { data = new FormData(form); }

    event.preventDefault();
    if (method === "GET") {
      url.search = new URLSearchParams(data).toString();
      go(url.href, null, true);
    } else {
      var hasFile = false;
      data.forEach(function (value) { if (value instanceof File && value.name) hasFile = true; });
      go(url.href, { method: "POST", body: hasFile ? data : new URLSearchParams(data) }, true);
    }
  });

  /* الرجوع والتقدّم في المتصفح */
  window.addEventListener("popstate", function () {
    if (!spaUrl(location.href)) { window.location.reload(); return; }
    go(location.href, null, false);
  });
})();
