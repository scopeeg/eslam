/* إسلام في الأحياء — محرك حل الاختبار */
(function () {
  "use strict";

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var shell = $("[data-exam]");
  if (!shell) return;

  var attemptId = shell.getAttribute("data-attempt");
  var form = $("[data-exam-form]", shell);
  if (!form) return;

  var cards = $$("[data-q]", form);
  var dots = $$("[data-goto]", shell);
  var prevBtn = $("[data-prev]", shell);
  var nextBtn = $("[data-next]", shell);
  var submitBtn = $("[data-open-submit]", shell);
  var answeredCount = $("[data-answered-count]", shell);
  var fill = $("[data-exam-fill]", shell);
  var position = $("[data-position]", shell);
  var timerBox = $("[data-timer]", shell);
  var timerText = $("[data-timer-text]", shell);
  var dialog = $("#submit-dialog");
  var unansweredNote = $("[data-unanswered-note]", dialog || document);
  var confirmBtn = $("[data-confirm-submit]", dialog || document);
  var current = 0;
  var submitting = false;
  var autoSubmitted = false;

  function toast(message, tone) {
    if (typeof window.toast === "function") window.toast(message, tone);
  }

  function answerOf(card) {
    var inputs = $$("input, textarea", card);
    var type = (inputs[0] && inputs[0].type) || "text";
    if (type === "radio" || type === "checkbox") {
      return $$("input:checked", card).map(function (input) { return input.value; });
    }
    var field = $("input, textarea", card);
    return field ? field.value.trim() : "";
  }

  function isAnswered(card) {
    var value = answerOf(card);
    return Array.isArray(value) ? value.length > 0 : value.length > 0;
  }

  function updateProgress() {
    var answered = 0;
    cards.forEach(function (card, index) {
      var done = isAnswered(card);
      if (done) answered += 1;
      if (dots[index]) dots[index].classList.toggle("is-answered", done);
    });
    if (answeredCount) answeredCount.textContent = answered;
    if (fill) fill.style.width = (cards.length ? answered / cards.length * 100 : 0).toFixed(1) + "%";
    if (unansweredNote) {
      var left = cards.length - answered;
      unansweredNote.textContent = left
        ? "لديك " + left + " سؤالًا بلا إجابة. يمكنك التسليم الآن أو الرجوع للمراجعة."
        : "أجبت عن جميع الأسئلة. راجعها قبل التسليم.";
    }
    return answered;
  }

  function show(index) {
    if (!cards.length) return;
    current = Math.max(0, Math.min(cards.length - 1, index));
    cards.forEach(function (card, i) { card.hidden = i !== current; });
    dots.forEach(function (dot, i) {
      dot.classList.toggle("is-current", i === current);
    });
    if (prevBtn) prevBtn.disabled = current === 0;
    if (nextBtn) nextBtn.hidden = current === cards.length - 1;
    if (submitBtn) submitBtn.hidden = current !== cards.length - 1;
    if (position) position.textContent = "سؤال " + (current + 1) + " من " + cards.length;
    var top = shell.getBoundingClientRect().top + window.scrollY - 84;
    if (window.scrollY > top + 20) window.scrollTo({ top: top, behavior: "smooth" });
  }

  function collect() {
    var answers = {};
    cards.forEach(function (card) {
      var qid = card.getAttribute("data-qid");
      var value = answerOf(card);
      if (Array.isArray(value)) {
        if (value.length) answers[qid] = value;
      } else if (value !== "") {
        answers[qid] = value;
      }
    });
    return answers;
  }

  function submit(auto) {
    if (submitting) return;
    submitting = true;
    var answers = collect();
    [confirmBtn, submitBtn].forEach(function (btn) {
      if (btn) { btn.disabled = true; btn.classList.add("is-loading"); }
    });
    fetch("/api/attempt/" + attemptId + "/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers: answers }),
    }).then(function (res) { return res.json(); }).then(function (data) {
      if (data && data.ok) {
        window.onbeforeunload = null;
        window.location.href = data.redirect || "/exams";
        return;
      }
      throw new Error("submit failed");
    }).catch(function () {
      submitting = false;
      [confirmBtn, submitBtn].forEach(function (btn) {
        if (btn) { btn.disabled = false; btn.classList.remove("is-loading"); }
      });
      toast(auto ? "انتهى الوقت وتعذّر التسليم. تحقّق من الاتصال." : "تعذّر تسليم الاختبار. حاول مجددًا.", "error");
      if (auto) window.setTimeout(function () { submit(true); }, 6000);
    });
  }

  function openSubmitDialog() {
    updateProgress();
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
  }

  if (prevBtn) prevBtn.addEventListener("click", function () { show(current - 1); });
  if (nextBtn) nextBtn.addEventListener("click", function () { show(current + 1); });
  if (submitBtn) submitBtn.addEventListener("click", openSubmitDialog);
  if (confirmBtn) confirmBtn.addEventListener("click", function () {
    if (dialog && dialog.open) dialog.close();
    submit(false);
  });

  dots.forEach(function (dot) {
    dot.addEventListener("click", function () {
      show(Number(dot.getAttribute("data-goto")) || 0);
    });
  });

  form.addEventListener("input", updateProgress);
  form.addEventListener("change", updateProgress);

  document.addEventListener("keydown", function (event) {
    var tag = (event.target.tagName || "").toUpperCase();
    if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
    if (event.key === "ArrowRight") { event.preventDefault(); show(current - 1); }
    if (event.key === "ArrowLeft") { event.preventDefault(); show(current + 1); }
  });

  /* المؤقت */
  var remaining = Math.max(0, Number(shell.getAttribute("data-remaining") || 0));
  var deadline = Date.now() + remaining * 1000;

  function paintTimer(seconds) {
    if (timerText) {
      var mins = Math.floor(seconds / 60);
      var secs = seconds % 60;
      timerText.textContent = String(mins).padStart(2, "0") + ":" + String(secs).padStart(2, "0");
    }
    if (timerBox) timerBox.classList.toggle("is-low", seconds <= 60);
  }

  function tick() {
    var seconds = Math.max(0, Math.round((deadline - Date.now()) / 1000));
    paintTimer(seconds);
    if (seconds <= 0) {
      clearInterval(timerHandle);
      if (!autoSubmitted && !submitting) {
        autoSubmitted = true;
        toast("انتهى وقت الاختبار، يجري التسليم تلقائيًا…", "info");
        submit(true);
      }
    }
  }

  var timerHandle = setInterval(tick, 1000);
  tick();

  window.onbeforeunload = function () {
    if (!submitting && !autoSubmitted) return "لديك اختبار قيد الحل. هل تريد المغادرة؟";
  };

  show(0);
  updateProgress();
})();
