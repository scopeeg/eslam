/* إسلام في الأحياء — بانِي الاختبارات (4 أنواع أسئلة) */
(function () {
  "use strict";

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var esc = function (value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  };

  var form = $("#exam-form");
  var builder = $("#question-builder");
  var empty = $("#builder-empty");
  var jsonField = $("#questions-json");
  var initialScript = $("#initial-questions");
  if (!form || !builder || !jsonField) return;

  var META = {
    mcq: { label: "اختيار متعدد", icon: "list-check", points: 2 },
    truefalse: { label: "صح وخطأ", icon: "toggle-left", points: 1 },
    short: { label: "نص قصير", icon: "writing", points: 1 },
    essay: { label: "مقالي", icon: "file-text", points: 5 },
  };

  function toast(message, tone) {
    if (typeof window.toast === "function") window.toast(message, tone);
  }

  function numberCards() {
    $$(".q-builder", builder).forEach(function (card, index) {
      var num = $(".q-builder__num", card);
      if (num) num.textContent = index + 1;
    });
    if (empty) empty.hidden = $$(".q-builder", builder).length > 0;
  }

  function updateSummary() {
    var total = 0;
    $$(".q-builder", builder).forEach(function (card) {
      var input = $("[data-points]", card);
      total += Math.max(0.5, parseFloat(input && input.value) || 1);
    });
    var count = $("[data-summary-count]");
    var points = $("[data-summary-points]");
    if (count) count.textContent = $$(".q-builder", builder).length;
    if (points) points.textContent = (Math.round(total * 10) / 10).toLocaleString("ar-EG");
    numberCards();
  }

  function optionRow(value, checked) {
    return '<div class="opt-row">' +
      '<label class="opt-row__pick" title="الإجابة الصحيحة"><input type="checkbox" data-correct ' + (checked ? "checked" : "") + '><span></span></label>' +
      '<input class="input opt-row__input" type="text" data-option value="' + esc(value) + '" placeholder="نص الاختيار…">' +
      '<button class="icon-btn opt-row__remove" type="button" data-remove-option aria-label="حذف الاختيار">' + window.ico("trash") + '</button>' +
      '</div>';
  }

  function kindBody(kind, data) {
    var options = data.options || [];
    var correct = (data.correct || []).map(String);
    if (kind === "mcq") {
      if (!options.length) options = ["", "", "", ""];
      return '<div class="builder-field">' +
        '<div class="builder-label"><span>الاختيارات <small>حدّد الإجابة أو الإجابات الصحيحة</small></span>' +
        '<button class="btn btn--ghost btn--sm" type="button" data-add-option>' + window.ico("plus") + ' اختيار</button></div>' +
        '<div class="builder-options" data-options>' +
        options.map(function (value, index) { return optionRow(value, correct.indexOf(String(index)) !== -1); }).join("") +
        '</div></div>';
    }
    if (kind === "truefalse") {
      var answer = (correct[0] || "true").toLowerCase() === "false" ? "false" : "true";
      return '<div class="builder-field"><span class="builder-label">الإجابة الصحيحة</span>' +
        '<div class="tf-pick">' +
        '<label class="tf-pick__item"><input type="radio" name="tf-' + Math.random().toString(36).slice(2) + '" data-tf value="true" ' + (answer === "true" ? "checked" : "") + '>' + window.ico("circle-check") + '<span>صح</span></label>' +
        '<label class="tf-pick__item"><input type="radio" name="tf-' + Math.random().toString(36).slice(2) + '" data-tf value="false" ' + (answer === "false" ? "checked" : "") + '>' + window.ico("circle-x") + '<span>خطأ</span></label>' +
        '</div></div>';
    }
    if (kind === "short") {
      return '<div class="builder-field"><label class="builder-label" for="short-' + Math.random().toString(36).slice(2) + '">الإجابات المقبولة <small>سطر لكل صيغة صحيحة</small></label>' +
        '<textarea class="textarea" data-short rows="3" placeholder="الخلية&#10;وحدة بناء الكائن الحي">' + esc(correct.join("\n")) + '</textarea>' +
        '<p class="builder-hint">' + window.ico("info-circle") + ' تتم المطابقة بعد تجاهل التشكيل والمسافات الزائدة.</p></div>';
    }
    return '<div class="builder-field"><div class="builder-note">' + window.ico("pencil") + '<div><b>سؤال مقالي</b><span>لن يُصحَّح تلقائيًا. ستضع الدرجة يدويًا من صفحة مراجعة المحاولات.</span></div></div></div>';
  }

  function cardHtml(kind, data) {
    data = data || {};
    var meta = META[kind] || META.mcq;
    var points = data.points != null ? data.points : meta.points;
    return '<article class="q-builder" data-q-kind="' + kind + '">' +
      '<header class="q-builder__head">' +
        '<span class="q-builder__num">1</span>' +
        '<span class="q-builder__type">' + window.ico(meta.icon) + ' ' + meta.label + '</span>' +
        '<label class="q-builder__points"><input class="input" type="number" min="0.5" step="0.5" data-points value="' + esc(points) + '"><span>درجة</span></label>' +
        '<div class="q-builder__tools">' +
          '<button class="icon-btn" type="button" data-move="-1" title="أعلى" aria-label="نقل لأعلى">' + window.ico("arrow-up") + '</button>' +
          '<button class="icon-btn" type="button" data-move="1" title="أسفل" aria-label="نقل لأسفل">' + window.ico("arrow-down") + '</button>' +
          '<button class="icon-btn q-builder__del" type="button" data-remove-question title="حذف السؤال" aria-label="حذف السؤال">' + window.ico("trash") + '</button>' +
        '</div>' +
      '</header>' +
      '<div class="q-builder__body">' +
        '<div class="builder-field"><label class="builder-label">نص السؤال <span class="req">*</span></label>' +
          '<textarea class="textarea" data-text rows="2" placeholder="اكتب السؤال هنا…">' + esc(data.text || "") + '</textarea></div>' +
        kindBody(kind, data) +
        '<div class="builder-field"><label class="builder-label">شرح الإجابة <small>اختياري — يظهر في مراجعة المحاولة</small></label>' +
          '<input class="input" type="text" data-explanation value="' + esc(data.explanation || "") + '" placeholder="لماذا هذه الإجابة صحيحة؟"></div>' +
      '</div>' +
    '</article>';
  }

  function normaliseQuestion(raw) {
    var kind = raw.kind;
    if (!META[kind]) kind = "mcq";
    var options = raw.options_list;
    if (!Array.isArray(options)) {
      try { options = JSON.parse(raw.options || "[]"); } catch (e) { options = []; }
    }
    var correct = raw.correct_list;
    if (!Array.isArray(correct)) {
      try { correct = JSON.parse(raw.correct || "[]"); } catch (e) { correct = []; }
    }
    return {
      kind: kind,
      text: raw.text || "",
      points: raw.points != null ? raw.points : META[kind].points,
      explanation: raw.explanation || "",
      options: (options || []).map(String),
      correct: (correct || []).map(String),
    };
  }

  function addQuestion(kind, data) {
    builder.insertAdjacentHTML("beforeend", cardHtml(kind, data || {}));
    var card = builder.lastElementChild;
    updateSummary();
    var textarea = $("[data-text]", card);
    if (textarea) textarea.focus();
    return card;
  }

  /* تحميل الأسئلة الحالية */
  var initial = [];
  if (initialScript) {
    try { initial = JSON.parse(initialScript.textContent || "[]"); } catch (e) { initial = []; }
  }
  if (!Array.isArray(initial)) initial = [];
  initial.forEach(function (raw) {
    var q = normaliseQuestion(raw);
    addQuestion(q.kind, q);
  });
  updateSummary();

  /* أزرار الإضافة */
  $$("[data-add-kind]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      addQuestion(btn.getAttribute("data-add-kind"), {});
    });
  });

  /* تفويض أحداث البناء */
  builder.addEventListener("click", function (event) {
    var target = event.target.closest("button");
    if (!target) return;

    if (target.hasAttribute("data-remove-question")) {
      var card = target.closest(".q-builder");
      if (card) {
        card.remove();
        updateSummary();
        toast("حُذف السؤال.", "info");
      }
      return;
    }

    if (target.hasAttribute("data-move")) {
      var current = target.closest(".q-builder");
      var direction = Number(target.getAttribute("data-move"));
      if (!current) return;
      if (direction < 0 && current.previousElementSibling) {
        current.parentNode.insertBefore(current, current.previousElementSibling);
      } else if (direction > 0 && current.nextElementSibling) {
        current.parentNode.insertBefore(current.nextElementSibling, current);
      }
      updateSummary();
      return;
    }

    if (target.hasAttribute("data-add-option")) {
      var options = $("[data-options]", target.closest(".q-builder"));
      if (options) {
        options.insertAdjacentHTML("beforeend", optionRow("", false));
        var last = options.lastElementChild;
        var input = last && last.querySelector("[data-option]");
        if (input) input.focus();
      }
      return;
    }

    if (target.hasAttribute("data-remove-option")) {
      var row = target.closest(".opt-row");
      var list = target.closest("[data-options]");
      if (row && list) {
        if ($$(".opt-row", list).length <= 2) {
          toast("يجب أن يبقى اختياران على الأقل.", "error");
          return;
        }
        row.remove();
      }
    }
  });

  builder.addEventListener("input", function (event) {
    if (event.target.matches("[data-points]")) updateSummary();
  });

  /* التحويل إلى JSON عند الحفظ */
  function serialize() {
    var items = [];
    $$(".q-builder", builder).forEach(function (card) {
      var kind = card.getAttribute("data-q-kind") || "mcq";
      var text = ($("[data-text]", card) || {}).value || "";
      var points = parseFloat(($("[data-points]", card) || {}).value) || 1;
      var explanation = ($("[data-explanation]", card) || {}).value || "";
      var options = [];
      var correct = [];

      if (kind === "mcq") {
        $$(".opt-row", card).forEach(function (row, index) {
          var input = $("[data-option]", row);
          options.push(input ? input.value.trim() : "");
          var pick = $("[data-correct]", row);
          if (pick && pick.checked) correct.push(String(index));
        });
      } else if (kind === "truefalse") {
        var tf = $("[data-tf]:checked", card);
        correct = [tf ? tf.value : "true"];
      } else if (kind === "short") {
        var shortField = $("[data-short]", card);
        correct = (shortField ? shortField.value : "")
          .split(/\r?\n|؛|;/).map(function (part) { return part.trim(); }).filter(Boolean);
      }

      items.push({
        kind: kind,
        text: text.trim(),
        points: Math.max(0.5, points),
        options: options,
        correct: correct,
        explanation: explanation.trim(),
      });
    });
    return items;
  }

  function invalidCard(card, message) {
    $$(".q-builder.is-invalid", builder).forEach(function (node) { node.classList.remove("is-invalid"); });
    card.classList.add("is-invalid");
    card.scrollIntoView({ behavior: "smooth", block: "center" });
    var field = $("[data-text]", card);
    if (field) field.focus({ preventScroll: true });
    toast(message, "error");
  }

  form.addEventListener("submit", function (event) {
    var items = serialize();
    if (!items.length) {
      event.preventDefault();
      toast("أضف سؤالًا واحدًا على الأقل قبل الحفظ.", "error");
      return;
    }
    var cards = $$(".q-builder", builder);
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var card = cards[i];
      if (!item.text) {
        event.preventDefault();
        invalidCard(card, "اكتب نص السؤال رقم " + (i + 1) + ".");
        return;
      }
      if (item.kind === "mcq") {
        var filled = item.options.filter(function (option) { return option.length > 0; });
        if (filled.length < 2) {
          event.preventDefault();
          invalidCard(card, "أضف اختيارين غير فارغين على الأقل للسؤال " + (i + 1) + ".");
          return;
        }
        if (!item.correct.length) {
          event.preventDefault();
          invalidCard(card, "حدّد الإجابة الصحيحة للسؤال " + (i + 1) + ".");
          return;
        }
      }
      if (item.kind === "short" && !item.correct.length) {
        event.preventDefault();
        invalidCard(card, "أضف إجابة مقبولة واحدة على الأقل للسؤال " + (i + 1) + ".");
        return;
      }
    }
    jsonField.value = JSON.stringify(items);
  });
})();
