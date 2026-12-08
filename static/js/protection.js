/* إسلام في الأحياء — حماية الواجهة: منع الزر الأيمن وأدوات المطور وإخفاء الروابط
   ملاحظة: هذه الطبقة رادعة فقط (المتصفح بيد المستخدم). الحماية الحقيقية تتم في الخادم:
   صلاحيات الدخول، رأس الأمان، وعدم كتابة رابط الفيديو في كود الصفحة. */
(function () {
  "use strict";

  var SCROLL_KEY = "ib-scroll-pos";
  var IS_ADMIN = false;      /* تُحدَّد عند التهيئة: صفحات الأدمن تسمح بتحديد النص ونسخه */
  var LOCK_HOLD_MS = 5000;   /* أقل مدة يبقى فيها الحجب بعد آخر إشارة كشف */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function isEditable(el) {
    return !!(el && el.closest && el.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']"));
  }

  var lastToast = 0;
  function notice(message) {
    var now = Date.now();
    if (now - lastToast < 2500) return;
    lastToast = now;
    if (typeof window.toast === "function") window.toast(message, "warning");
  }

  /* ── 1. الزر الأيمن والضغط المطوّل: ممنوع في كل مكان إلا حقول الكتابة ── */
  function blockContextMenu() {
    document.addEventListener("contextmenu", function (e) {
      if (isEditable(e.target)) return;
      e.preventDefault();
      notice("القائمة اليمنى غير متاحة في هذا التطبيق.");
    }, true);
    document.addEventListener("auxclick", function (e) {
      if (e.button === 2) e.preventDefault();
    }, true);
  }

  /* ── 2. التحديد والنسخ والسحب (الأدمن يحتاج نسخ الأرقام فيُستثنى من التحديد) ── */
  function blockSelectionAndDrag() {
    var css = document.createElement("style");
    css.textContent =
      "a, img, svg, video { -webkit-user-drag: none; user-drag: none; -webkit-touch-callout: none; }" +
      "body.ib-protect-select, body.ib-protect-select * { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }" +
      "body.ib-protect-select input, body.ib-protect-select textarea, body.ib-protect-select select, body.ib-protect-select [contenteditable='true'] { -webkit-user-select: text; user-select: text; }" +
      "@media print { body.ib-protect-select > * { display: none !important; } }" +
      "html.ib-locked body > *:not(.ib-guard) { visibility: hidden !important; }" +
      ".ib-guard { position: fixed; inset: 0; z-index: 2147483000; display: grid; place-items: center; padding: 24px; text-align: center; background: #07160f; color: #fff; font: 700 17px/1.9 'Cairo', system-ui, sans-serif; }" +
      ".ib-guard small { display: block; font-weight: 500; font-size: 13px; opacity: .65; margin-top: 6px; }";
    document.head.appendChild(css);

    document.addEventListener("dragstart", function (e) {
      if (isEditable(e.target)) return;
      e.preventDefault();
    }, true);

    document.addEventListener("selectstart", function (e) {
      if (IS_ADMIN || isEditable(e.target)) return;
      e.preventDefault();
    }, true);

    ["copy", "cut"].forEach(function (name) {
      document.addEventListener(name, function (e) {
        if (IS_ADMIN || isEditable(e.target)) return;
        e.preventDefault();
        notice("نسخ المحتوى غير مسموح.");
      }, true);
    });
  }

  /* ── 3. اختصارات لوحة المفاتيح (ويندوز/لينكس/ماك) ── */
  function blockShortcuts() {
    document.addEventListener("keydown", function (e) {
      var code = e.code || "";
      var ctrl = e.ctrlKey || e.metaKey;
      var editable = isEditable(e.target);
      var blocked = false;

      if (e.key === "F12" || code === "F12") blocked = true;
      /* أدوات المطور: Ctrl+Shift+I/J/C/K/M  و Cmd+Opt+I/J/C */
      else if (ctrl && e.shiftKey && /^Key[IJCKM]$/.test(code)) blocked = true;
      else if (e.metaKey && e.altKey && /^Key[IJCU]$/.test(code)) blocked = true;
      /* عرض المصدر وحفظ الصفحة */
      else if (ctrl && !e.shiftKey && (code === "KeyU" || code === "KeyS")) blocked = true;
      /* الطباعة وتحديد الكل خارج الأدمن وخارج حقول الكتابة */
      else if (!IS_ADMIN && ctrl && code === "KeyP") blocked = true;
      else if (!IS_ADMIN && !editable && ctrl && code === "KeyA") blocked = true;

      if (blocked) {
        e.preventDefault();
        e.stopPropagation();
        notice("هذا الإجراء غير مسموح.");
        return false;
      }
    }, true);

    /* لقطة الشاشة بزر PrintScreen: نفرّغ الحافظة (إجراء رادع فقط) */
    document.addEventListener("keyup", function (e) {
      if (IS_ADMIN || e.key !== "PrintScreen") return;
      try { navigator.clipboard.writeText(""); } catch (err) { /* ignore */ }
      notice("التقاط الشاشة غير مسموح.");
    }, true);
  }

  /* ── 4. كشف أدوات المطور وحجب الصفحة ما دامت مفتوحة ──
     إشارتان لا تتأثران بالتكبير ولا بالألواح الجانبية للمتصفح:
     (أ) توقّف تعليمة debugger عند فتح الأدوات، (ب) قراءة الكونسول لخاصية كائن مراقَب. */
  var lockedUntil = 0;
  var guardEl = null;

  function showGuard() {
    document.documentElement.classList.add("ib-locked");
    $$("video").forEach(function (v) { try { v.pause(); } catch (e) { /* ignore */ } });
    if (!guardEl) {
      guardEl = document.createElement("div");
      guardEl.className = "ib-guard";
      guardEl.innerHTML = "<div>أدوات المطور مفتوحة<small>أغلقها لمتابعة استخدام التطبيق</small></div>";
      document.body.appendChild(guardEl);
    }
  }

  function hideGuard() {
    document.documentElement.classList.remove("ib-locked");
    if (guardEl && guardEl.parentNode) guardEl.parentNode.removeChild(guardEl);
    guardEl = null;
  }

  function detectDevTools() {
    var probe = new Image();
    var consoleHit = false;
    Object.defineProperty(probe, "id", { get: function () { consoleHit = true; return ""; } });

    function tick() {
      var hit = false;
      var t0 = performance.now();
      try { (new Function("debugger;"))(); } catch (e) { /* ignore */ }
      if (performance.now() - t0 > 120) hit = true;

      consoleHit = false;
      try { console.debug(probe); } catch (e) { /* ignore */ }
      if (consoleHit) hit = true;
      try { console.clear(); } catch (e) { /* ignore */ }

      var now = Date.now();
      if (hit) lockedUntil = now + LOCK_HOLD_MS;
      if (now < lockedUntil) showGuard(); else hideGuard();
    }

    window.setInterval(tick, 1200);
    tick();
  }

  /* ── 5. إخفاء الروابط: لا يظهر العنوان في شريط حالة المتصفح عند المرور ──
     يُطبَّق خارج الأدمن فقط (الأدمن يحتاج فتح الروابط في تبويب جديد). */
  function hideLinkTargets() {
    function stash(a) {
      if (!a || a.__ibHref || !a.hasAttribute("href")) return;
      var href = a.getAttribute("href");
      if (!href || href.charAt(0) === "#" || /^(javascript|mailto|tel|blob|data):/i.test(href)) return;
      a.__ibHref = href;
      a.removeAttribute("href");
      a.setAttribute("role", "link");
    }
    function restore(a) {
      if (!a || !a.__ibHref) return;
      a.setAttribute("href", a.__ibHref);
      a.removeAttribute("role");
      a.__ibHref = null;
    }
    function go(a, newTab) {
      var href = a.__ibHref;
      if (!href) return;
      if (newTab || a.getAttribute("target") === "_blank") window.open(href, "_blank", "noopener,noreferrer");
      else window.location.assign(href);
    }

    document.addEventListener("pointerover", function (e) {
      if (e.pointerType !== "mouse") return;
      stash(e.target.closest && e.target.closest("a[href]"));
    }, true);
    document.addEventListener("pointerout", function (e) {
      if (e.pointerType !== "mouse") return;
      var a = e.target.closest && e.target.closest("a");
      if (a && !(e.relatedTarget && a.contains(e.relatedTarget))) restore(a);
    }, true);
    document.addEventListener("click", function (e) {
      var a = e.target.closest && e.target.closest("a");
      if (!a || !a.__ibHref || e.button !== 0) return;
      e.preventDefault();
      go(a, e.ctrlKey || e.metaKey || e.shiftKey);
    }, true);
    document.addEventListener("auxclick", function (e) {
      var a = e.target.closest && e.target.closest("a");
      if (!a || !a.__ibHref || e.button !== 1) return;
      e.preventDefault();
      go(a, true);
    }, true);
    window.addEventListener("pagehide", function () { $$("a").forEach(restore); });
  }

  /* الروابط الخارجية لا ترسل عنوان صفحتك ولا تتحكم في نافذتك */
  function hardenExternalLinks() {
    $$("a[href]").forEach(function (a) {
      var url;
      try { url = new URL(a.getAttribute("href"), location.href); } catch (e) { return; }
      if (url.origin !== location.origin && /^https?:$/.test(url.protocol)) a.setAttribute("rel", "noopener noreferrer");
    });
  }

  /* ── 6. حفظ/استعادة موضع التمرير ── */
  function saveScrollPosition() {
    try {
      var data = { main: window.scrollY };
      $$("[data-scroll-save]").forEach(function (el) {
        data[el.getAttribute("data-scroll-save")] = el.scrollTop;
      });
      sessionStorage.setItem(SCROLL_KEY, JSON.stringify(data));
    } catch (e) { /* ignore */ }
  }

  function restoreScrollPosition() {
    try {
      var data = JSON.parse(sessionStorage.getItem(SCROLL_KEY) || "{}");
      if (data.main && data.main > 0) window.scrollTo(0, data.main);
      Object.keys(data).forEach(function (key) {
        if (key === "main") return;
        var el = $("[data-scroll-save='" + key + "']");
        if (el) el.scrollTop = data[key];
      });
    } catch (e) { /* ignore */ }
  }

  window.addEventListener("beforeunload", saveScrollPosition);
  window.addEventListener("scroll", function () {
    clearTimeout(window._scrollSaveTimer);
    window._scrollSaveTimer = setTimeout(saveScrollPosition, 200);
  }, { passive: true });

  /* ── 7. الصور والفيديو ── */
  function protectMedia() {
    $$("img, video").forEach(function (el) { el.setAttribute("draggable", "false"); });
  }

  /* المنع يبدأ فورًا قبل اكتمال الصفحة */
  blockContextMenu();
  blockShortcuts();

  function init() {
    IS_ADMIN = !!$(".admin-shell");
    if (!IS_ADMIN) document.body.classList.add("ib-protect-select");
    blockSelectionAndDrag();
    protectMedia();
    hardenExternalLinks();
    if (!IS_ADMIN) hideLinkTargets();
    detectDevTools();
    restoreScrollPosition();
    document.body.classList.add("protection-enabled");
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
