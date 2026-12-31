/* =========================================================
   The ReminderHood — account and plans pages
   /plans: prices, monthly/yearly switch, choosing a plan (Paystack checkout)
   /account: sign in / create account, plans held, access, stop renewal, change card, sign out
   Uses window.RH_ME from main.js (one /api/auth request per page).
   ========================================================= */
(() => {
  "use strict";
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const icon = (id) => `<svg aria-hidden="true"><use href="/assets/icons.svg?v=20261226#${id}"/></svg>`;
  const naira = (n) => "₦" + Number(n).toLocaleString("en-NG");
  const day = (ms) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  // only a path on this site ("//x", "/\\x" and paths with tabs or spaces can lead elsewhere once a browser parses them)
  const safeNext = (n) => {
    if (typeof n !== "string" || !/^\/(?![\/\\])/.test(n) || /[\x00-\x20\x7f\\]/.test(n)) return "/account";
    try { const u = new URL(n, location.origin); return u.origin === location.origin ? u.pathname + u.search + u.hash : "/account"; } catch (e) { return "/account"; }
  };
  const me = () => (window.RH_ME ? window.RH_ME() : Promise.resolve(null));
  const qs = new URLSearchParams(location.search);
  function status(el, msg, kind) {
    if (!el) return;
    el.textContent = msg || "";
    el.classList.toggle("is-err", kind === "err");
    el.classList.toggle("is-ok", kind === "ok");
  }
  async function post(url, body) {
    const r = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Something went wrong. Try again.");
    return j;
  }

  /* ---------- /plans ---------- */
  function initPlans() {
    const grid = $(".plans-grid");
    if (!grid) return;
    const st = $("[data-plans-status]");
    let prices = { learners: { monthly: 1999, yearly: 19990 }, creators: { monthly: 2999, yearly: 29990 }, all: { monthly: 4999, yearly: 49990 } };
    let interval = "monthly", payments = null, user = null, busy = false;

    const paint = () => {
      $$(".billing-switch button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.interval === interval)));
      $$("[data-plan]", grid).forEach((card) => {
        const p = prices[card.dataset.plan]; if (!p) return;
        $("[data-price]", card).textContent = naira(p[interval]);
        $("[data-per]", card).textContent = interval === "yearly" ? "/ year" : "/ month";
        $("[data-note]", card).textContent = interval === "yearly" ? `Two months free compared with ${naira(p.monthly)} a month` : "";
        const mine = user && user.plans.find((x) => x.tier === card.dataset.plan && x.interval === interval && x.renews);
        const btn = $("[data-choose]", card);
        card.classList.toggle("is-current", !!mine);
        btn.disabled = !!mine;
        btn.textContent = mine ? "Your plan" : `Choose ${$("h3", card).textContent}`;
      });
    };
    async function choose(tier) {
      if (busy) return;
      if (!user) { location.href = `/account?mode=signup&next=${encodeURIComponent(`/plans?choose=${tier}-${interval}`)}`; return; }
      busy = true; status(st, "Opening Paystack…");
      try { const r = await post("/api/billing", { op: "checkout", tier, interval }); location.href = r.url; }
      catch (e) { status(st, e.message, "err"); busy = false; }
    }
    $$(".billing-switch button").forEach((b) => b.addEventListener("click", () => { interval = b.dataset.interval; paint(); }));
    grid.addEventListener("click", (e) => { const b = e.target.closest("[data-choose]"); if (b && !b.disabled) choose(b.dataset.choose); });

    Promise.all([fetch("/api/plans", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null), me()]).then(([plans, r]) => {
      if (plans && plans.plans) { plans.plans.forEach((p) => { prices[p.id] = p.prices; }); payments = plans.payments; }
      user = r && r.user;
      if (payments === false) status(st, user ? "Payments open soon, in shaa Allah. Your account is ready for when they do." : "Payments open soon, in shaa Allah. You can create your account now.");
      else if (plans && plans.mode === "test") status(st, "Test mode: no real money is taken yet.");
      const want = (qs.get("choose") || "").match(/^(learners|creators|all)-(monthly|yearly)$/);
      if (want) { interval = want[2]; history.replaceState(null, "", "/plans"); }
      paint();
      if (want && user && payments) choose(want[1]);
    });
    paint();
  }

  /* ---------- /account ---------- */
  function initAccount() {
    const form = $("[data-auth]");
    if (!form) return;
    const st = $("[data-acct-status]"), ast = $("[data-auth-status]");
    const signedIn = $("[data-signed-in]"), notReady = $("[data-not-ready]");
    const resetForm = $("[data-reset]"), rst = $("[data-reset-status]");
    const forgotBtn = $("[data-forgot]"), forgotRow = $("[data-forgot-row]");
    const next = safeNext(qs.get("next") || "/account");
    const resetToken = (qs.get("reset") || "").trim();
    let mode = qs.get("mode") === "signup" ? "signup" : "login", mailOn = false;

    const setMode = (m) => {
      mode = m;
      $$("[data-mode]", form).forEach((b) => b.setAttribute("aria-selected", String(b.dataset.mode === m)));
      $("[data-auth-title]", form).textContent = m === "signup" ? "Create your account" : "Sign in";
      $("[data-auth-submit]", form).textContent = m === "signup" ? "Create account" : "Sign in";
      $("[data-name-field]", form).hidden = m !== "signup";
      $("#acPass").autocomplete = m === "signup" ? "new-password" : "current-password";
      forgotRow.hidden = !(mailOn && m === "login");
      status(ast, "");
    };
    $$("[data-mode]", form).forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));

    function show(which) {
      form.hidden = which !== "auth"; signedIn.hidden = which !== "in";
      notReady.hidden = which !== "notready"; resetForm.hidden = which !== "reset";
    }

    function renderUser(u) {
      show("in");
      $("[data-hello]").textContent = `As-salamu alaykum, ${u.name || u.email.split("@")[0]}`;
      $("[data-who]").textContent = `Signed in as ${u.email}${u.google ? " (Google)" : ""}`;
      const list = $("[data-plan-list]");
      if (!u.plans.length) {
        list.innerHTML = `<div class="acct-plan"><b>Free account</b><span>You can use Cave Ash’ari and AjrHunter. Plans add the Deen in Bits courses and the Pro features.</span></div>`;
      } else {
        list.innerHTML = u.plans.map((p) => {
          const when = p.status === "attention" ? `A renewal payment failed on ${esc(p.name)}. Paystack will try again; you can change your card.`
            : p.renews ? `Renews on ${day(p.paidUntil)}` : `Won’t renew. Yours until ${day(p.paidUntil)}`;
          const acts = p.renews || p.status === "attention"
            ? `<div class="acct-row"><button class="btn btn--ghost btn--sm" type="button" data-card="${p.tier}:${p.interval}">Change card</button><button class="btn btn--ghost btn--sm" type="button" data-cancel="${p.tier}:${p.interval}">Stop renewal</button></div>` : "";
          return `<div class="acct-plan"><b>${esc(p.name)} · ${p.interval === "yearly" ? "Yearly" : "Monthly"}</b><span>${when}</span>${acts}</div>`;
        }).join("");
      }
      const a = u.access || {};
      $("[data-access]").innerHTML = [["learn", "Deen in Bits courses"], ["pro", "Pro features in our apps"]]
        .map(([k, t]) => `<li class="${a[k] ? "yes" : "no"}">${icon(a[k] ? "i-check" : "i-minus")}<span>${t}${a[k] ? "" : " (not on your plan)"}</span></li>`).join("");
      $("[data-see-plans]").firstChild.textContent = u.plans.length ? "Change plan" : "See plans";
    }

    signedIn.addEventListener("click", async (e) => {
      const c = e.target.closest("[data-cancel]"), k = e.target.closest("[data-card]");
      if (c) {
        if (!c.dataset.armed) { c.dataset.armed = "1"; c.textContent = "Tap again to stop renewal"; setTimeout(() => { if (c.isConnected) { delete c.dataset.armed; c.textContent = "Stop renewal"; } }, 4000); return; }
        const [tier, interval] = c.dataset.cancel.split(":"); c.disabled = true;
        try { const r = await post("/api/billing", { op: "cancel", tier, interval }); renderUser(r.user); status(st, "Renewal stopped. You keep your plan until the date shown.", "ok"); }
        catch (err) { status(st, err.message, "err"); c.disabled = false; }
      } else if (k) {
        const [tier, interval] = k.dataset.card.split(":"); k.disabled = true;
        try { const r = await post("/api/billing", { op: "card", tier, interval }); location.href = r.url; }
        catch (err) { status(st, err.message, "err"); k.disabled = false; }
      }
    });
    $("[data-signout]").addEventListener("click", async () => {
      await post("/api/auth", { action: "logout" }).catch(() => {});
      location.href = "/account";
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = $("#acEmail").value.trim(), password = $("#acPass").value;
      if (!email || !password) { status(ast, "Enter your email and password.", "err"); return; }
      status(ast, mode === "signup" ? "Creating your account…" : "Signing in…");
      try {
        const r = await post("/api/auth", { action: mode, email, password, name: $("#acName").value });
        $("#acPass").value = "";
        if (next !== "/account") { location.href = next; return; }
        renderUser(r.user);
        if (r.user.isNew) status(st, "Welcome to The ReminderHood. Your account is ready.", "ok");
      } catch (err) { status(ast, err.message, "err"); }
    });

    // Forgot password: send the reset link to the email typed in the form.
    forgotBtn.addEventListener("click", async () => {
      const email = $("#acEmail").value.trim();
      if (!email) { status(ast, "Type your email above first, then tap Forgot password?.", "err"); $("#acEmail").focus(); return; }
      if (forgotBtn.disabled) return;
      forgotBtn.disabled = true; status(ast, "Sending the reset link…");
      try {
        const r = await post("/api/auth", { action: "forgot", email });
        status(ast, r.message || "If an account exists for that email, a reset link is on its way. Check your inbox and spam.", "ok");
      } catch (err) { status(ast, err.message, "err"); }
      forgotBtn.disabled = false;
    });

    // Reset link from the email: save the new password and sign in.
    resetForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const password = $("#rsPass").value, btn = $("[data-reset-submit]", resetForm);
      if (password.length < 8) { status(rst, "Use a password of at least 8 characters.", "err"); return; }
      if (btn.disabled) return;
      btn.disabled = true; status(rst, "Saving your new password…");
      try {
        const r = await post("/api/auth", { action: "reset", token: resetToken, password });
        $("#rsPass").value = "";
        history.replaceState(null, "", "/account");
        renderUser(r.user);
        status(st, r.message || "Your password is changed. You are signed in.", "ok");
      } catch (err) { status(rst, err.message, "err"); btn.disabled = false; }
    });
    $("[data-reset-back]").addEventListener("click", () => { location.href = "/account"; });

    me().then(async (r) => {
      if (!r || !r.configured) { show("notready"); return; }
      mailOn = !!r.mail;
      if (resetToken) { show("reset"); $("#rsPass").focus(); return; }
      const g = $("[data-google]");
      if (r.google) { g.hidden = false; $("[data-google-or]").hidden = false; g.href = `/api/google?start=1&next=${encodeURIComponent(next)}`; }
      if (qs.get("auth_error")) status(st, qs.get("auth_error"), "err");
      if (!r.user) { setMode(mode); show("auth"); clean(); return; }
      if (next !== "/account" && !qs.get("paid")) { location.replace(next); return; }
      renderUser(r.user);
      if (qs.get("welcome")) status(st, "Welcome to The ReminderHood. Your account is ready.", "ok");
      const ref = qs.get("reference") || qs.get("trxref");
      if (qs.get("paid") && ref) {
        status(st, "Confirming your payment…");
        try { const v = await post("/api/billing", { op: "verify", reference: ref }); renderUser(v.user); status(st, "Payment received. JazakAllahu khayran, your plan is active.", "ok"); }
        catch (err) { status(st, `${err.message} If you were charged, your plan will show here within a few minutes.`, "err"); }
      }
      clean();
    });
    function clean() { if (location.search) history.replaceState(null, "", "/account" + (next !== "/account" ? `?next=${encodeURIComponent(next)}` : "")); }
  }

  document.addEventListener("DOMContentLoaded", () => { initPlans(); initAccount(); });
})();
