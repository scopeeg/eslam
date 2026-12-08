// Screenshot key pages of the app using Edge + CDP.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT = path.join(__dirname, 'shots');
const PORT = 9333;
const BASE = 'http://127.0.0.1:5000';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForDevtools() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch (e) { /* retry */ }
    await sleep(300);
  }
  throw new Error('devtools not reachable');
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let id = 0;
    const pending = new Map();
    const events = [];
    ws.onopen = () => resolve({
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const msgId = ++id;
          pending.set(msgId, { res, rej });
          ws.send(JSON.stringify({ id: msgId, method, params }));
        });
      },
      waitFor(name, timeout = 15000) {
        return new Promise((res, rej) => {
          const started = Date.now();
          const timer = setInterval(() => {
            const hit = events.findIndex((e) => e.method === name);
            if (hit >= 0) {
              const [ev] = events.splice(hit, 1);
              clearInterval(timer);
              res(ev.params);
            } else if (Date.now() - started > timeout) {
              clearInterval(timer);
              res(null);
            }
          }, 60);
        });
      },
      events,
      close() { ws.close(); },
    });
    ws.onmessage = (raw) => {
      const msg = JSON.parse(raw.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(JSON.stringify(msg.error)));
        else p.res(msg.result);
      } else if (msg.method) {
        events.push(msg);
        if (events.length > 300) events.shift();
      }
    };
    ws.onerror = reject;
  });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const userDir = path.join(process.env.TEMP, 'edge-shots-' + Date.now());
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
    '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1440,1000',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + userDir,
    'about:blank',
  ], { stdio: 'ignore' });

  try {
    const target = await waitForDevtools();
    const cdp = await connect(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

    async function nav(url, settle = 900) {
      const loaded = cdp.waitFor('Page.loadEventFired');
      await cdp.send('Page.navigate', { url: BASE + url });
      await loaded;
      await sleep(settle);
      try {
        await cdp.send('Runtime.evaluate', {
          expression: 'document.fonts && document.fonts.ready',
          awaitPromise: true,
        });
      } catch (e) { /* ignore */ }
      await sleep(300);
    }

    async function shot(name, full = true) {
      const params = { format: 'png', captureBeyondViewport: full };
      if (full) {
        const metrics = await cdp.send('Page.getLayoutMetrics');
        const size = metrics.cssContentSize || metrics.contentSize;
        if (size && size.height) {
          params.clip = {
            x: 0, y: 0,
            width: Math.ceil(size.width),
            height: Math.min(4200, Math.ceil(size.height)),
            scale: 1,
          };
        }
      }
      const { data } = await cdp.send('Page.captureScreenshot', params);
      fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(data, 'base64'));
      console.log('shot', name);
    }

    async function login(username, password) {
      await cdp.send('Network.clearBrowserCookies');
      await nav('/login');
      await cdp.send('Runtime.evaluate', {
        expression: `fetch('/login',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username:'${username}',password:'${password}'})}).then(r=>r.status)`,
        awaitPromise: true,
      });
      await sleep(400);
    }

    // visitor
    await cdp.send('Network.clearBrowserCookies');
    await nav('/');
    await shot('01-landing');
    await nav('/login');
    await shot('02-login');

    // student
    await login('ahmed', '1234');
    await nav('/library');
    await shot('03-library');
    await nav('/lesson/1');
    await shot('04-lesson');
    await nav('/pdfs');
    await shot('05-pdfs');
    await nav('/exams');
    await shot('06-exams');
    const started = await cdp.send('Runtime.evaluate', {
      expression: `fetch('/exam/1/start',{method:'POST'}).then(r=>r.url)`,
      awaitPromise: true,
      returnByValue: true,
    });
    const attemptUrl = started.result && started.result.value;
    if (attemptUrl) {
      await nav(attemptUrl.replace(BASE, ''));
      await shot('07-attempt');
    }
    await nav('/profile');
    await shot('08-profile');
    await nav('/parent');
    await shot('09-parent-gate');
    await cdp.send('Runtime.evaluate', {
      expression: `fetch('/parent/unlock',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({password:'1111'})}).then(r=>r.status)`,
      awaitPromise: true,
    });
    await sleep(400);
    await nav('/parent');
    await shot('10-parent-dashboard');
    await nav('/library');
    await cdp.send('Runtime.evaluate', { expression: `document.querySelector('[data-open-search]') && document.querySelector('[data-open-search]').click()` });
    await sleep(300);
    await cdp.send('Runtime.evaluate', {
      expression: `(function(){var i=document.querySelector('[data-search-input]');if(!i)return; i.value='الخلية'; i.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    });
    await sleep(900);
    await shot('11-search-overlay');

    // admin
    await login('admin', 'admin123');
    await nav('/admin');
    await shot('12-admin-dashboard');
    await nav('/admin/content');
    await shot('13-admin-content');
    await nav('/admin/files');
    await shot('14-admin-files');
    await nav('/admin/exams');
    await shot('15-admin-exams');
    await nav('/admin/exams/1/edit');
    await shot('16-admin-exam-edit', false);
    await nav('/admin/attempts');
    await shot('17-admin-attempts');
    await nav('/admin/attempt/1');
    await shot('18-admin-review');
    await nav('/admin/students');
    await shot('19-admin-students');
    await nav('/admin/reports');
    await shot('20-admin-reports');
    await nav('/admin/settings');
    await shot('21-admin-settings');

    // dark mode landing
    await cdp.send('Network.clearBrowserCookies');
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await nav('/');
    await shot('22-landing-dark');
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

    // mobile
    await login('ahmed', '1234');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await nav('/library');
    await shot('23-mobile-library');
    await nav('/lesson/1');
    await shot('24-mobile-lesson');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

    // 404
    await cdp.send('Network.clearBrowserCookies');
    await nav('/nope');
    await shot('25-error');

    // console errors
    const errors = cdp.events.filter((e) => e.method === 'Runtime.exceptionThrown');
    console.log('JS exceptions:', errors.length);
    errors.slice(0, 10).forEach((e) => {
      const d = e.params.exceptionDetails;
      console.log(' -', d.text, d.exception && d.exception.description ? d.exception.description.split('\n')[0] : '');
    });

    cdp.close();
  } finally {
    edge.kill();
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
