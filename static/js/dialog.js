/* نوافذ التأكيد والتنبيه بنفس ستايل الموقع، بدل نوافذ المتصفح الأصلية.
   الاستخدام:
     ibDialog.confirm("نص السؤال", { tone: "danger", okText: "حذف" }).then(function (ok) { ... });
     ibDialog.alert("نص التنبيه");
   وأي نموذج عليه data-confirm="..." يظهر له تأكيد تلقائيًا. */
(function () {
  "use strict";

  var ICONS = { danger: "trash", warn: "alert-triangle", info: "info-circle" };
  var TITLES = { danger: "تأكيد الحذف", warn: "تأكيد الإجراء", info: "تنبيه" };
  var dlg = null, titleEl, textEl, iconEl, okBtn, cancelBtn, current = null, closing = false, queue = [];

  function build() {
    dlg = document.createElement("dialog");
    dlg.className = "modal ib-dialog";
    dlg.setAttribute("aria-labelledby", "ib-dialog-title");
    dlg.setAttribute("aria-describedby", "ib-dialog-text");
    dlg.innerHTML =
      '<div class="modal__card ib-dialog__card">' +
        '<div class="ib-dialog__icon" data-ibd-icon></div>' +
        '<h2 id="ib-dialog-title" data-ibd-title></h2>' +
        '<p id="ib-dialog-text" data-ibd-text></p>' +
        '<div class="modal__foot ib-dialog__foot">' +
          '<button class="btn btn--soft" type="button" data-ibd-cancel></button>' +
          '<button class="btn" type="button" data-ibd-ok></button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(dlg);
    titleEl = dlg.querySelector("[data-ibd-title]");
    textEl = dlg.querySelector("[data-ibd-text]");
    iconEl = dlg.querySelector("[data-ibd-icon]");
    okBtn = dlg.querySelector("[data-ibd-ok]");
    cancelBtn = dlg.querySelector("[data-ibd-cancel]");

    okBtn.addEventListener("click", function () { finish(true); });
    cancelBtn.addEventListener("click", function () { finish(false); });
    dlg.addEventListener("cancel", function (e) { e.preventDefault(); finish(false); }); /* زر Esc */
    dlg.addEventListener("click", function (e) { if (e.target === dlg) finish(false); }); /* الضغط خارج النافذة */
  }

  function finish(result) {
    if (!current) return;
    var done = current;
    current = null;
    closing = true;
    dlg.classList.add("is-closing");
    setTimeout(function () {
      if (dlg.open) dlg.close();
      dlg.classList.remove("is-closing");
      closing = false;
      done.resolve(result);
      next();
    }, 120);
  }

  function next() {
    if (current || closing || !queue.length) return;
    current = queue.shift();
    if (!dlg) build();
    var o = current.opts;
    dlg.setAttribute("data-tone", o.tone);
    iconEl.innerHTML = '<svg class="ico" aria-hidden="true"><use href="/static/icons.svg#' + ICONS[o.tone] + '"/></svg>';
    titleEl.textContent = o.title;
    textEl.textContent = o.message;
    okBtn.textContent = o.okText;
    okBtn.className = "btn " + (o.tone === "danger" ? "btn--danger-solid" : "btn--primary");
    cancelBtn.textContent = o.cancelText;
    cancelBtn.hidden = !o.cancelable;
    dlg.showModal();
    /* في الحذف يبدأ التركيز على «إلغاء» تجنبًا للضغط بالخطأ */
    (o.tone === "danger" && o.cancelable ? cancelBtn : okBtn).focus();
  }

  function open(message, opts, cancelable) {
    opts = opts || {};
    var tone = opts.tone || (cancelable ? "warn" : "info");
    if (!ICONS[tone]) tone = "warn";
    return new Promise(function (resolve) {
      queue.push({
        resolve: resolve,
        opts: {
          message: String(message == null ? "" : message),
          tone: tone,
          title: opts.title || TITLES[tone],
          okText: opts.okText || (cancelable ? "تأكيد" : "حسنًا"),
          cancelText: opts.cancelText || "إلغاء",
          cancelable: cancelable
        }
      });
      next();
    });
  }

  window.ibDialog = {
    confirm: function (message, opts) { return open(message, opts, true); },
    alert: function (message, opts) { return open(message, opts, false).then(function () {}); }
  };
  /* أي window.alert قديم يظهر بنفس الشكل */
  window.alert = function (message) { window.ibDialog.alert(message); };

  /* ── تأكيد النماذج: <form data-confirm="..."> ── */
  function guessTone(message) { return /حذف|رفض|نهائي/.test(message) ? "danger" : "warn"; }
  function guessOk(message) {
    if (/حذف/.test(message)) return "نعم، احذف";
    if (/رفض/.test(message)) return "نعم، ارفض";
    return "تأكيد";
  }

  document.addEventListener("submit", function (e) {
    var form = e.target;
    if (!form || !form.hasAttribute || !form.hasAttribute("data-confirm")) return;
    if (form.__ibConfirmed) { form.__ibConfirmed = false; return; }
    e.preventDefault();
    e.stopImmediatePropagation();
    var message = form.getAttribute("data-confirm");
    var submitter = e.submitter;
    window.ibDialog.confirm(message, {
      tone: form.getAttribute("data-confirm-tone") || guessTone(message),
      okText: form.getAttribute("data-confirm-ok") || guessOk(message),
      title: form.getAttribute("data-confirm-title") || ""
    }).then(function (ok) {
      if (!ok) return;
      form.__ibConfirmed = true;
      if (form.requestSubmit) form.requestSubmit(submitter || undefined); else form.submit();
    });
  }, true);
})();
