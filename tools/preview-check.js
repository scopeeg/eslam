// Reproduce the admin -> student preview flow in a real browser.
const path = require('path');
const { spawn } = require('child_process');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9342;
const BASE = process.env.AUDIT_BASE || 'http://127.0.0.1:5000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const userDir = path.join(process.env.TEMP, 'edge-preview-' + Date.now());
  const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
    '--hide-scrollbars', '--window-size=1280,900', '--remote-debugging-port=' + PORT,
    '--user-data-dir=' + userDir, 'about:blank'], { stdio: 'ignore' });
  process.on('exit', () => edge.kill());
  try {
    let target = null;
    for (let i = 0; i < 60 && !target; i++) {
      try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page'); } catch (e) {}
      if (!target) await sleep(300);
    }
    if (!target) throw new Error('devtools not reachable');

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    const events = [];
    ws.onmessage = (raw) => {
      const msg = JSON.parse(raw.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result);
      } else if (msg.method) events.push(msg);
    };
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const send = (method, params = {}) => new Promise((res, rej) => {
      const msgId = ++id; pending.set(msgId, { res, rej });
      ws.send(JSON.stringify({ id: msgId, method, params }));
    });
    const waitFor = (name, timeout = 20000) => new Promise((resolve) => {
      const started = Date.now();
      const timer = setInterval(() => {
        const hit = events.findIndex((e) => e.method === name);
        if (hit >= 0) { clearInterval(timer); resolve(events.splice(hit, 1)[0].params); }
        else if (Date.now() - started > timeout) { clearInterval(timer); resolve(null); }
      }, 60);
    });
    const js = async (expression, awaitPromise = false) => {
      const out = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
      if (out.exceptionDetails) throw new Error(JSON.stringify(out.exceptionDetails).slice(0, 300));
      return out.result ? out.result.value : undefined;
    };
    await send('Page.enable'); await send('Runtime.enable');

    const nav = async (url) => {
      const loaded = waitFor('Page.loadEventFired');
      await send('Page.navigate', { url: BASE + url });
      const ev = await loaded; await sleep(400);
      return ev;
    };

    await nav('/login');
    await js(`fetch('/login',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username:'admin',password:'admin123'})}).then(r=>r.status)`, true);
    await sleep(300);

    await nav('/admin/students');
    const forms = await js(`Array.from(document.querySelectorAll('form')).map(f=>f.getAttribute('action'))`);
    console.log('student forms:', JSON.stringify(forms));

    const preview = await js(`(function(){
      var f = Array.from(document.querySelectorAll('form')).find(f => /\\/preview$/.test(f.getAttribute('action')||''));
      if (!f) return 'no-preview-form';
      f.submit();
      return f.getAttribute('action');
    })()`);
    console.log('submitted preview form:', preview);
    await sleep(1500);

    const after = await js(`({
      url: location.pathname,
      title: document.title,
      forbidden: document.body.innerText.includes('ليست لديك صلاحية'),
      body: document.body.innerText.slice(0, 220)
    })`);
    console.log('after submit:', JSON.stringify(after));
    ws.close(); process.exit(0);
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
})();