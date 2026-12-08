/* إسلام في الأحياء — تفاعلات لوحة التحكم + تنقّل بدون إعادة تحميل الصفحة */
(function () {
  "use strict";

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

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
  }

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
    if ($$("script:not([src])", doc.body).length) return true;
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

    /* تحديث القائمة الجانبية (الرابط النشط وقائمة الصفوف) مع إبقاء حالة الانبساط */
    var nav = $(".admin-nav");
    var newNav = $(".admin-nav", doc);
    if (nav && newNav) {
      var oldGrades = $(".nav-grades", nav);
      var wasOpen = !!(oldGrades && oldGrades.open);
      var scroll = nav.scrollTop;
      nav.innerHTML = newNav.innerHTML;
      var grades = $(".nav-grades", nav);
      if (grades && wasOpen) grades.open = true;
      nav.scrollTop = scroll;
    }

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
