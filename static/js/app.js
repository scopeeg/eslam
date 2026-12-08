/* إسلام في الأحياء — تفاعلات الواجهة العامة */
(function () {
  "use strict";

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ── أيقونات SVG ─────────────────────────────────────── */
  var ICONS = "/static/icons.svg" + (window.IB_STATIC_VERSION ? "?v=" + window.IB_STATIC_VERSION : "");
  function ico(name, cls) {
    return '<svg class="ico' + (cls ? " " + cls : "") + '" aria-hidden="true"><use href="' + ICONS + "#" + name + '"/></svg>';
  }
  function setIcon(el, name) {
    var use = el && el.querySelector("use");
    if (use) use.setAttribute("href", ICONS + "#" + name);
  }
  window.ico = window.ico || ico;
  window.setIcon = window.setIcon || setIcon;

  /* ── الوضع الليلي ─────────────────────────────────────── */
  function applyTheme(theme, persist) {
    document.documentElement.setAttribute("data-theme", theme);
    $$("[data-theme-toggle]").forEach(function (btn) {
      setIcon(btn, theme === "dark" ? "sun" : "moon");
    });
    var meta = $('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#0b0f0c" : "#f3f2ec");
    if (persist) {
      try { localStorage.setItem("ib-theme", theme); } catch (e) {}
    }
  }
  applyTheme(document.documentElement.getAttribute("data-theme") || "light", false);
  $$("[data-theme-toggle]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      applyTheme(next, true);
    });
  });

  /* ── قائمة الحساب ─────────────────────────────────────── */
  var account = $("[data-account]");
  if (account) {
    var accountBtn = $("[data-account-toggle]", account);
    if (accountBtn) {
      accountBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        account.classList.toggle("is-open");
      });
    }
    document.addEventListener("click", function (e) {
      if (!account.contains(e.target)) account.classList.remove("is-open");
    });
  }

  /* ── التنبيهات ────────────────────────────────────────── */
  function dismissToast(node) {
    if (!node || node.classList.contains("is-out")) return;
    node.classList.add("is-out");
    setTimeout(function () { node.remove(); }, 320);
  }
  $$("[data-toast]").forEach(function (node) {
    setTimeout(function () { dismissToast(node); }, 5600);
  });
  window.toast = function (message, kind) {
    var stack = $("[data-toasts]");
    if (!stack) return;
    var icon = kind === "error" ? "alert-triangle" : kind === "success" ? "circle-check" : "info-circle";
    var node = document.createElement("div");
    node.className = "toast toast--" + (kind || "info");
    node.setAttribute("data-toast", "");
    node.innerHTML = ico(icon) + "<span></span>";
    node.querySelector("span").textContent = message;
    stack.appendChild(node);
    setTimeout(function () { dismissToast(node); }, 5000);
  };

  /* ── البحث ────────────────────────────────────────────── */
  var overlay = $("[data-search-overlay]");
  if (overlay) {
    var searchInput = $("[data-search-input]", overlay);
    var searchResults = $("[data-search-results]", overlay);
    var searchTimer = null;
    var lastQuery = "";

    function openSearch() {
      overlay.classList.add("is-open");
      setTimeout(function () { if (searchInput) searchInput.focus(); }, 40);
    }
    function closeSearch() {
      overlay.classList.remove("is-open");
    }
    function escapeHtml(value) {
      return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
      });
    }
    function renderSearch(items) {
      if (!searchResults) return;
      if (!items.length) {
        searchResults.innerHTML = '<div class="search-empty">لا توجد نتائج مطابقة. جرّب كلمة أخرى.</div>';
        return;
      }
      searchResults.innerHTML = items.map(function (item) {
        return '<a class="search-result" href="' + escapeHtml(item.url) + '">' +
          '<span class="search-result__cover" style="--c1:' + escapeHtml(item.color1 || "#34D399") + ';--c2:' + escapeHtml(item.color2 || "#065F46") + '">' +
          ico("player-play") + "</span>" +
          '<div><b>' + escapeHtml(item.title) + '</b><span>' + escapeHtml(item.unit_title) + ' · ' + escapeHtml(item.duration || 0) + '</span></div>' +
          ico("chevron-left") + "</a>";
      }).join("");
    }
    function runSearch(query) {
      lastQuery = query;
      if (!query || query.length < 2) {
        searchResults.innerHTML = '<div class="search-empty">ابدأ الكتابة للبحث داخل مكتبتك.</div>';
        return;
      }
      searchResults.innerHTML = '<div class="search-empty">جارٍ البحث…</div>';
      fetch("/api/search?q=" + encodeURIComponent(query), { headers: { "Accept": "application/json" } })
        .then(function (res) { return res.json(); })
        .then(function (data) { if (lastQuery === query) renderSearch(data.results || []); })
        .catch(function () {
          if (lastQuery === query) searchResults.innerHTML = '<div class="search-empty">تعذّر البحث الآن. حاول مجددًا.</div>';
        });
    }
    $$("[data-open-search]").forEach(function (btn) { btn.addEventListener("click", openSearch); });
    $$("[data-close-search]").forEach(function (btn) { btn.addEventListener("click", closeSearch); });
    if (searchInput) {
      searchInput.addEventListener("input", function () {
        var value = searchInput.value.trim();
        clearTimeout(searchTimer);
        searchTimer = setTimeout(function () { runSearch(value); }, 220);
      });
    }
    document.addEventListener("keydown", function (e) {
      var typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target.tagName || "").toUpperCase());
      if (e.key === "/" && !typing) { e.preventDefault(); openSearch(); }
      if (e.key === "Escape" && overlay.classList.contains("is-open")) closeSearch();
    });
  }

  /* ── شريط الأدمن في الجوال ───────────────────────────── */
  var sideToggle = $("[data-admin-side-toggle]");
  var adminSide = $("[data-admin-side]");
  var adminOverlay = $("[data-admin-overlay]");
  if (sideToggle && adminSide) {
    function closeSide() {
      adminSide.classList.remove("is-open");
      if (adminOverlay) adminOverlay.classList.remove("is-open");
    }
    sideToggle.addEventListener("click", function () {
      adminSide.classList.toggle("is-open");
      if (adminOverlay) adminOverlay.classList.toggle("is-open", adminSide.classList.contains("is-open"));
    });
    if (adminOverlay) adminOverlay.addEventListener("click", closeSide);
    $$(".admin-nav a", adminSide).forEach(function (link) { link.addEventListener("click", closeSide); });
  }

  /* ── صفحة الطلاب: بحث بالاسم أو الهاتف + تصفية وترتيب ── */
  var studentView = { q: "", stage: "", state: "", type: "", sort: "default" }; /* يبقى بعد تنفيذ أي إجراء */

  function foldText(value) {
    return String(value || "").toLowerCase()
      .replace(/[\u064B-\u0652\u0670\u0640]/g, "")
      .replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه")
      .replace(/[٠-٩]/g, function (d) { return d.charCodeAt(0) - 0x0660; })
      .replace(/[۰-۹]/g, function (d) { return d.charCodeAt(0) - 0x06F0; })
      .replace(/\s+/g, " ").trim();
  }

  function initStudents(root) {
    var box = $("[data-students]", root);
    if (!box) return;
    var search = $("[data-student-search]", box);
    var stage = $("[data-student-stage]", box);
    var type = $("[data-student-type]", box);
    var sort = $("[data-student-sort]", box);
    var tabs = $$("[data-student-state]", box);
    var list = $("[data-student-list]", box);
    var items = $$("[data-student-row]", list);
    var empty = $("[data-student-empty]", box);
    var count = $("[data-student-count]", box);

    function get(el, key) { return el.getAttribute("data-" + key) || ""; }

    function matches(item, query) {
      if (!query) return true;
      /* استعلام رقمي: يُبحث في أرقام الطالب وولي الأمر بأي صيغة */
      if (/^\+?[0-9\s\-()]+$/.test(query)) {
        var digits = query.replace(/[^0-9]/g, "").replace(/^00/, "");
        return !!digits && (get(item, "phones") + " " + get(item, "user")).indexOf(digits) !== -1;
      }
      var text = foldText(get(item, "name") + " " + get(item, "user"));
      return query.split(" ").every(function (word) { return text.indexOf(word) !== -1; });
    }

    function apply() {
      var query = foldText(studentView.q);
      var shown = 0;
      items.slice().sort(function (a, b) {
        if (studentView.sort === "name") return get(a, "name").localeCompare(get(b, "name"), "ar");
        if (studentView.sort === "newest") return get(b, "created").localeCompare(get(a, "created"));
        if (studentView.sort === "minutes") return get(b, "minutes") - get(a, "minutes");
        return get(a, "index") - get(b, "index");
      }).forEach(function (item) {
        var show = matches(item, query) &&
          (!studentView.stage || get(item, "stage") === studentView.stage) &&
          (!studentView.state || get(item, "state") === studentView.state) &&
          (!studentView.type || get(item, "type") === studentView.type);
        item.hidden = !show;
        if (show) shown += 1;
        list.appendChild(item);
      });
      if (empty) empty.hidden = shown !== 0;
      if (count) count.textContent = "المعروض: " + shown;
      tabs.forEach(function (tab) {
        var on = get(tab, "student-state") === studentView.state;
        tab.classList.toggle("is-active", on);
        tab.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }

    search.value = studentView.q;
    stage.value = studentView.stage;
    if (type) type.value = studentView.type;
    sort.value = studentView.sort;
    search.addEventListener("input", function () { studentView.q = search.value; apply(); });
    stage.addEventListener("change", function () { studentView.stage = stage.value; apply(); });
    if (type) type.addEventListener("change", function () { studentView.type = type.value; apply(); });
    sort.addEventListener("change", function () { studentView.sort = sort.value; apply(); });
    tabs.forEach(function (tab) {
      tab.addEventListener("click", function () { studentView.state = get(tab, "student-state"); apply(); });
    });
    apply();
  }

  /* ── نتائج الاختبارات: بحث وتصفية داخل مجموعات الاختبارات ── */
  var resultView = { q: "", stage: "", exam: "", state: "" };

  function initResults(root) {
    var box = $("[data-results]", root);
    if (!box) return;
    var search = $("[data-result-search]", box);
    var stage = $("[data-result-stage]", box);
    var exam = $("[data-result-exam]", box);
    var tabs = $$("button[data-result-state]", box);
    var groups = $$("[data-result-group]", box);
    var empty = $("[data-result-empty]", box);
    var count = $("[data-result-count]", box);
    var initial = box.getAttribute("data-initial-state");
    if (initial) resultView = { q: "", stage: "", exam: "", state: initial };
    groups.forEach(function (group) { group.__open = group.open; });

    function get(el, key) { return el.getAttribute("data-" + key) || ""; }

    function matches(item, title, query) {
      if (!query) return true;
      if (/^\+?[0-9\s\-()]+$/.test(query)) {
        var digits = query.replace(/[^0-9]/g, "").replace(/^00/, "");
        return !!digits && (get(item, "phones") + " " + get(item, "user")).indexOf(digits) !== -1;
      }
      var text = foldText(get(item, "name") + " " + get(item, "user") + " " + title);
      return query.split(" ").every(function (word) { return text.indexOf(word) !== -1; });
    }

    function apply() {
      var query = foldText(resultView.q);
      var filtering = !!(query || resultView.state || resultView.exam);
      var total = 0;
      groups.forEach(function (group) {
        var inGroup = (!resultView.stage || get(group, "stage") === resultView.stage) &&
          (!resultView.exam || get(group, "exam") === resultView.exam);
        var shown = 0;
        $$("[data-result-row]", group).forEach(function (item) {
          var show = inGroup && matches(item, get(group, "title"), query) &&
            (!resultView.state || get(item, "state") === resultView.state);
          item.hidden = !show;
          if (show) shown += 1;
        });
        group.hidden = !shown;
        group.open = filtering ? true : group.__open;
        total += shown;
      });
      if (empty) empty.hidden = total !== 0;
      if (count) count.textContent = "المعروض: " + total;
      tabs.forEach(function (tab) {
        var on = get(tab, "result-state") === resultView.state;
        tab.classList.toggle("is-active", on);
        tab.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }

    search.value = resultView.q;
    stage.value = resultView.stage;
    exam.value = resultView.exam;
    search.addEventListener("input", function () { resultView.q = search.value; apply(); });
    stage.addEventListener("change", function () { resultView.stage = stage.value; apply(); });
    exam.addEventListener("change", function () { resultView.exam = exam.value; apply(); });
    tabs.forEach(function (tab) {
      tab.addEventListener("click", function () { resultView.state = get(tab, "result-state"); apply(); });
    });
    apply();
  }

  /* ── ربط عناصر المحتوى (يُستدعى عند التحميل وبعد كل تنقّل بدون إعادة تحميل) ── */
  function initContent(root) {
    root = root || document;
    /* ── النوافذ المنبثقة ─────────────────────────────────── */
    function openDialog(dialog) {
      if (!dialog) return;
      if (typeof dialog.showModal === "function") {
        if (!dialog.open) dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
    }
    function closeDialog(dialog) {
      if (!dialog) return;
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
    function fillForm(trigger, dialog) {
      var selector = trigger.getAttribute("data-fill-form");
      var form = selector ? $(selector) : dialog.querySelector("form");
      if (!form) return;
      form.reset();
      Array.prototype.forEach.call(trigger.attributes, function (attr) {
        if (attr.name.indexOf("data-field-") !== 0) return;
        var name = attr.name.slice("data-field-".length);
        var field = form.elements.namedItem(name);
        if (!field) return;
        var value = attr.value;
        if (field.type === "checkbox") {
          field.checked = value === "1" || value === "true" || value === "on";
          return;
        }
        if (field.type === "radio") {
          var target = form.querySelector('[name="' + name + '"][value="' + value.replace(/"/g, '\\"') + '"]');
          if (target) target.checked = true;
          return;
        }
        field.value = value;
      });
    }
    $$("[data-dialog-open]", root).forEach(function (trigger) {
      trigger.addEventListener("click", function (e) {
        e.preventDefault();
        var dialog = $(trigger.getAttribute("data-dialog-open"));
        if (!dialog) return;
        fillForm(trigger, dialog);
        var title = dialog.querySelector("[data-dialog-title]");
        if (title) title.textContent = trigger.getAttribute("data-dialog-label") || title.textContent;
        openDialog(dialog);
      });
    });
    $$("[data-dialog-close]", root).forEach(function (btn) {
      btn.addEventListener("click", function () {
        closeDialog(btn.closest("dialog"));
      });
    });
    $$("dialog.modal", root).forEach(function (dialog) {
      dialog.addEventListener("click", function (e) {
        if (e.target === dialog) closeDialog(dialog);
      });
    });

    /* نافذة تعديل الطالب: توجيه النموذج للطالب المختار */
    $$("[data-edit-student]", root).forEach(function (btn) {
      btn.addEventListener("click", function () {
        var form = $("#edit-dialog form");
        if (form) form.setAttribute("action", "/admin/students/" + btn.getAttribute("data-edit-student") + "/edit");
      });
    });

    initStudents(root);
    initResults(root);

    /* تأكيد الحذف */
    $$("form[data-confirm]", root).forEach(function (form) {
      form.addEventListener("submit", function (e) {
        if (!window.confirm(form.getAttribute("data-confirm"))) e.preventDefault();
      });
    });

    /* ── عرض الرفوف / الشبكة ─────────────────────────────── */
    var shelves = $("[data-shelves]", root);
    var viewToggle = $("[data-view-toggle]", root);
    if (shelves && viewToggle) {
      var savedView = "shelf";
      try { savedView = localStorage.getItem("ib-view") || "shelf"; } catch (e) {}
      function setView(view) {
        shelves.classList.toggle("is-grid", view === "grid");
        $$("[data-view]", viewToggle).forEach(function (btn) {
          btn.classList.toggle("is-active", btn.getAttribute("data-view") === view);
        });
        try { localStorage.setItem("ib-view", view); } catch (e) {}
      }
      setView(savedView);
      $$("[data-view]", viewToggle).forEach(function (btn) {
        btn.addEventListener("click", function () { setView(btn.getAttribute("data-view")); });
      });
    }

    /* ── فلترة الوحدات ───────────────────────────────────── */
    var unitFilters = $("[data-unit-filters]", root);
    if (unitFilters) {
      $$("[data-unit-filter]", unitFilters).forEach(function (btn) {
        btn.addEventListener("click", function () {
          var unit = btn.getAttribute("data-unit-filter");
          $$("[data-unit-filter]", unitFilters).forEach(function (other) { other.classList.toggle("is-active", other === btn); });
          $$("[data-unit]", shelves || document).forEach(function (section) {
            section.hidden = unit !== "all" && section.getAttribute("data-unit") !== unit;
          });
        });
      });
    }

    /* ── فلترة ملفات PDF للطالب ──────────────────────────── */
    var pdfSearch = $("[data-pdf-search]", root);
    if (pdfSearch) {
      var pdfFilter = "all";
      var pdfCards = $$("[data-pdf-card]", root);
      var pdfEmpty = $("[data-pdf-empty]", root);
      function filterPdfs() {
        var q = pdfSearch.value.trim().toLowerCase();
        var visible = 0;
        pdfCards.forEach(function (card) {
          var matchText = (card.getAttribute("data-title") || "").toLowerCase().indexOf(q) !== -1;
          var matchFilter = pdfFilter === "all" || card.getAttribute("data-dl") === "1";
          var show = matchText && matchFilter;
          card.hidden = !show;
          if (show) visible++;
        });
        if (pdfEmpty) pdfEmpty.hidden = visible !== 0;
      }
      pdfSearch.addEventListener("input", filterPdfs);
      $$("[data-pdf-filter]", root).forEach(function (btn) {
        btn.addEventListener("click", function () {
          pdfFilter = btn.getAttribute("data-pdf-filter");
          $$("[data-pdf-filter]", root).forEach(function (other) { other.classList.toggle("is-active", other === btn); });
          filterPdfs();
        });
      });
    }

    /* ── فلترة ملفات الأدمن ──────────────────────────────── */
    var fileSearch = $("[data-file-search]", root);
    if (fileSearch) {
      var fileStage = "all";
      var fileRows = $$("[data-file-row]", root);
      var fileEmpty = $("[data-file-empty]", root);
      function filterFiles() {
        var q = fileSearch.value.trim().toLowerCase();
        var visible = 0;
        fileRows.forEach(function (row) {
          var matchText = (row.getAttribute("data-file-title") || "").toLowerCase().indexOf(q) !== -1;
          var matchStage = fileStage === "all" || row.getAttribute("data-file-stage") === fileStage;
          var show = matchText && matchStage;
          row.hidden = !show;
          if (show) visible++;
        });
        if (fileEmpty) fileEmpty.hidden = visible !== 0;
      }
      fileSearch.addEventListener("input", filterFiles);
      $$("[data-file-filter]", root).forEach(function (btn) {
        btn.addEventListener("click", function () {
          fileStage = btn.getAttribute("data-file-filter");
          $$("[data-file-filter]", root).forEach(function (other) { other.classList.toggle("is-active", other === btn); });
          filterFiles();
        });
      });
    }

    /* ── إكمال الدرس ─────────────────────────────────────── */
    var completeBtn = $("[data-complete-lesson]", root);
    if (completeBtn) {
      completeBtn.addEventListener("click", function () {
        var lessonId = completeBtn.getAttribute("data-lesson-id");
        completeBtn.disabled = true;
        fetch("/api/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lesson_id: Number(lessonId) })
        }).then(function (res) { return res.json(); }).then(function (data) {
          if (data.ok) {
            completeBtn.innerHTML = ico("circle-check") + " تم إكمال الدرس";
            completeBtn.classList.remove("btn--primary");
            completeBtn.classList.add("btn--soft");
            $$("[data-lesson-ring], [data-side-ring]", root).forEach(function (ring) {
              ring.style.setProperty("--p", 100);
              ring.style.background = "conic-gradient(var(--accent) calc(100% * 1%), var(--bg-soft) 0)";
            });
            $$("[data-ring-label], [data-side-label]", root).forEach(function (label) { label.textContent = "100%"; });
            var sideText = $("[data-side-text]", root);
            if (sideText) sideText.textContent = "أكملت هذا الدرس، أحسنت!";
            if (window.toast) window.toast("تم تسجيل الدرس كمكتمل.", "success");
          } else {
            completeBtn.disabled = false;
            if (window.toast) window.toast("تعذّر حفظ التقدم. حاول مجددًا.", "error");
          }
        }).catch(function () {
          completeBtn.disabled = false;
          if (window.toast) window.toast("تعذّر الاتصال. حاول مجددًا.", "error");
        });
      });
    }

    /* ── ظهور تدريجي ─────────────────────────────────────── */
    var revealNodes = $$(".reveal", root);
    if (revealNodes.length) {
      if ("IntersectionObserver" in window) {
        var observer = new IntersectionObserver(function (entries) {
          entries.forEach(function (entry) {
            if (entry.isIntersecting) {
              entry.target.classList.add("in");
              observer.unobserve(entry.target);
            }
          });
        }, { threshold: 0.12 });
        revealNodes.forEach(function (node) { observer.observe(node); });
      } else {
        revealNodes.forEach(function (node) { node.classList.add("in"); });
      }
    }
  }
  window.IB = { init: initContent };
  initContent(document);
})();


/* ── توسيط حرف الأفاتار بصريًا (حسب حدود الحرف الفعلية لا حدود الخط) ── */
(function () {
  "use strict";
  var ctx = document.createElement("canvas").getContext("2d");
  function fix(el) {
    if (!el || el.__centered || el.querySelector("svg")) return;
    var txt = (el.textContent || "").trim();
    if (!txt) return;
    var cs = getComputedStyle(el);
    if (!cs.fontSize) return;
    ctx.font = cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily;
    var ch = Array.from(txt)[0];
    var m = ctx.measureText(ch);
    if (m.fontBoundingBoxAscent === undefined || m.actualBoundingBoxAscent === undefined) return;
    var delta = (m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2 - (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    el.__centered = true;
    el.textContent = "";
    var s = document.createElement("span");
    s.className = "avatar__t";
    s.textContent = ch;
    s.style.transform = "translateY(" + (-delta).toFixed(2) + "px)";
    el.appendChild(s);
  }
  function run(root) {
    Array.prototype.forEach.call((root || document).querySelectorAll(".avatar"), fix);
  }
  function start() {
    var go = function () {
      run(document);
      new MutationObserver(function (list) {
        list.forEach(function (r) {
          Array.prototype.forEach.call(r.addedNodes, function (n) {
            if (n.nodeType !== 1) return;
            if (n.classList && n.classList.contains("avatar")) fix(n); else run(n);
          });
        });
      }).observe(document.body, { childList: true, subtree: true });
    };
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(go); else go();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
