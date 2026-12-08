// DOM/layout audit for the app using Edge + CDP.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9334;
const BASE = process.env.AUDIT_BASE || 'http://127.0.0.1:5000';
const OUT = path.join(__dirname, 'shots');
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
        return new Promise((res) => {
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
        if (events.length > 400) events.shift();
      }
    };
    ws.onerror = reject;
  });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const userDir = path.join(process.env.TEMP, 'edge-audit-' + Date.now());
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
    '--hide-scrollbars', '--window-size=1440,1000',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + userDir,
    'about:blank',
  ], { stdio: 'ignore' });

  const report = [];
  try {
    const target = await waitForDevtools();
    const cdp = await connect(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    if (process.env.AUDIT_DEVICE === 'mobile') {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    }
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

    async function evalJs(expression, awaitPromise = false) {
      const out = await cdp.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
      if (out.exceptionDetails) {
        return { __error: out.exceptionDetails.text + ' ' + (out.exceptionDetails.exception && out.exceptionDetails.exception.description || '') };
      }
      return out.result ? out.result.value : undefined;
    }

    async function nav(url, settle = 700) {
      const loaded = cdp.waitFor('Page.loadEventFired');
      await cdp.send('Page.navigate', { url: BASE + url });
      await loaded;
      await sleep(settle);
      try { await evalJs('document.fonts && document.fonts.ready', true); } catch (e) { /* ignore */ }
      await sleep(200);
    }

    async function login(username, password) {
      await cdp.send('Network.clearBrowserCookies');
      await nav('/login');
      await evalJs(`fetch('/login',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username:'${username}',password:'${password}'})}).then(r=>r.status)`, true);
      await sleep(350);
    }

    const auditExpression = `(function(){
      var vw = window.innerWidth;
      var overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      var offenders = [];
      var nodes = document.body ? document.body.querySelectorAll('*') : [];
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        var cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
        if (cs.position === 'fixed') continue;
        var r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        if (r.right > vw + 2 || r.left < -2) {
          var cls = (el.className && typeof el.className === 'string') ? el.className.split(' ').slice(0, 3).join('.') : '';
          offenders.push({ tag: el.tagName.toLowerCase(), cls: cls, left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) });
          if (offenders.length >= 8) break;
        }
      }
      var broken = [];
      var imgs = document.images || [];
      for (var j = 0; j < imgs.length; j++) {
        if (!imgs[j].complete || imgs[j].naturalWidth === 0) broken.push(imgs[j].getAttribute('src'));
      }
      var fixedTap = [];
      document.querySelectorAll('a,button').forEach(function(a){
        var r=a.getBoundingClientRect();
        if(r.width>0 && r.height>0 && (r.width<24 || r.height<24)) fixedTap.push((a.textContent||'').trim().slice(0,20)+':'+Math.round(r.width)+'x'+Math.round(r.height));
      });
      return {
        title: document.title,
        lang: document.documentElement.lang,
        dir: document.documentElement.dir,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: vw,
        overflow: overflow,
        offenders: offenders,
        brokenImages: broken,
        smallTargets: fixedTap.slice(0, 6),
        fontLoaded: getComputedStyle(document.body).fontFamily.startsWith('Cairo,') &&
          Array.from(document.fonts).some(face => face.family === 'Cairo' && face.status === 'loaded'),
        bodyBg: getComputedStyle(document.body).backgroundColor,
        bodyColor: getComputedStyle(document.body).color
      };
    })()`;

    async function auditPage(name, url, readyExpression) {
      await nav(url);
      if (readyExpression) {
        const ready = await evalJs(readyExpression);
        if (!ready) report.push({ page: name, error: 'ready check failed' });
      }
      const data = await evalJs(auditExpression);
      report.push(Object.assign({ page: name, url }, data));
    }

    // Student section
    await login('ahmed', '1234');
    await auditPage('library', '/library');
    await auditPage('lesson', '/lesson/1');
    await auditPage('pdfs', '/pdfs');
    await auditPage('exams', '/exams');
    await auditPage('profile', '/profile');
    await auditPage('parent-gate', '/parent');
    await evalJs(`fetch('/parent/unlock',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({password:'1111'})}).then(r=>r.status)`, true);
    await auditPage('parent-dashboard', '/parent');

    // start attempt
    let started = null;
    if (!process.env.AUDIT_SKIP_START) {
      started = await evalJs(`fetch('/exam/1/start',{method:'POST'}).then(r=>r.url)`, true);
      if (started && started.indexOf('/attempt/') > -1) {
        await auditPage('attempt', started.replace(BASE, ''), `!!document.querySelector('[data-exam]')`);
      } else {
        report.push({ page: 'attempt', error: 'start failed: ' + started });
      }
    }

    // Interactions on library
    await nav('/library');
    const shelfCheck = await evalJs(`(function(){
      var s=document.querySelector('[data-shelves]');
      var t=document.querySelector('[data-view-toggle]');
      var gridBtn=t&&t.querySelector('[data-view="grid"]');
      if(!s||!gridBtn)return {ok:false};
      gridBtn.click();
      var grid=s.classList.contains('is-grid');
      var books=s.querySelectorAll('.book').length;
      var shelfBtn=t.querySelector('[data-view="shelf"]');
      shelfBtn.click();
      var shelf=!s.classList.contains('is-grid');
      var firstUnit=document.querySelector('[data-unit-filter]:not([data-unit-filter="all"])');
      var filtered=null;
      if(firstUnit){firstUnit.click();var hidden=0;document.querySelectorAll('[data-unit]').forEach(function(x){if(x.hidden)hidden++;});filtered={hidden:hidden,count:document.querySelectorAll('[data-unit]').length};document.querySelector('[data-unit-filter="all"]').click();}
      return {ok:true,grid:grid,shelf:shelf,books:books,filtered:filtered};
    })()`);
    report.push({ page: 'interaction-library', result: shelfCheck });

    // Library grid screenshot data: scroll width in grid mode
    await evalJs(`document.querySelector('[data-view="grid"]').click()`);
    await sleep(300);
    const gridData = await evalJs(auditExpression);
    report.push(Object.assign({ page: 'library-grid', url: '/library' }, gridData));

    // Search overlay interaction
    await nav('/library');
    const searchCheck = await evalJs(`new Promise(function(resolve){
      var btn=document.querySelector('[data-open-search]');
      if(!btn) return resolve({ok:false,reason:'no trigger'});
      btn.click();
      setTimeout(function(){
        var input=document.querySelector('[data-search-input]');
        var overlay=document.querySelector('[data-search-overlay]');
        if(!input) return resolve({ok:false,reason:'no input'});
        input.value='الخلية';
        input.dispatchEvent(new Event('input',{bubbles:true}));
        setTimeout(function(){
          var links=overlay.querySelectorAll('a[href]');
          resolve({ok:true,open:overlay.classList.contains('is-open')||getComputedStyle(overlay).opacity!=='0',results:links.length});
        },900);
      },300);
    })`, true);
    report.push({ page: 'interaction-search', result: searchCheck });

    // Lesson player check (ملف مباشر أو مشغّل مدمج)
    await nav('/lesson/1');
    const playerCheck = await evalJs(`new Promise(function(resolve){
      var shell=document.querySelector('[data-player]');
      var kind=shell&&shell.getAttribute('data-kind');
      var video=document.querySelector('#lesson-video');
      if(!shell) return resolve({ok:false});
      if(kind!=='file') return resolve({kind:kind,src:shell.getAttribute('data-src'),embedBox:!!document.querySelector('[data-embed]'),hasCover:!!document.querySelector('[data-player-cover]')});
      if(!video) return resolve({ok:false,kind:kind});
      var done=false;
      var timer=setTimeout(function(){if(!done){done=true;resolve({kind:kind,src:video.getAttribute('src'),readyState:video.readyState,duration:video.duration,error:video.error?video.error.code:'timeout',controls:!!document.querySelector('[data-play]'),hasCover:!!document.querySelector('[data-player-cover]')});}},6000);
      video.addEventListener('loadedmetadata',function(){
        if(done)return;done=true;clearTimeout(timer);
        resolve({kind:kind,src:video.getAttribute('src'),readyState:video.readyState,duration:video.duration,error:video.error?video.error.code:null,controls:!!document.querySelector('[data-play]'),hasCover:!!document.querySelector('[data-player-cover]')});
      });
      video.addEventListener('error',function(){
        if(done)return;done=true;clearTimeout(timer);
        resolve({kind:kind,src:video.getAttribute('src'),readyState:video.readyState,error:video.error?video.error.code:null,controls:!!document.querySelector('[data-play]'),hasCover:!!document.querySelector('[data-player-cover]')});
      });
    })`, true);
    report.push({ page: 'interaction-player', result: playerCheck });

    // Attempt interaction: answer first question + palette + submit dialog
    if (started && started.indexOf('/attempt/') > -1) {
      await nav(started.replace(BASE, ''));
      const attemptCheck = await evalJs(`(function(){
        var cards=document.querySelectorAll('[data-q]');
        var first=cards[0];
        var radio=first&&first.querySelector('input[type="radio"],input[type="checkbox"]');
        if(radio){radio.checked=true;radio.dispatchEvent(new Event('change',{bubbles:true}));}
        var dot=document.querySelector('[data-goto="1"]');
        if(dot)dot.click();
        var dialog=document.querySelector('#submit-dialog');
        var submit=document.querySelector('[data-open-submit]');
        if(submit)submit.click();
        return {cards:cards.length,answered:document.querySelector('[data-answered-count]')?document.querySelector('[data-answered-count]').textContent:null,dotAnswered:dot?dot.classList.contains('is-answered'):null,dialogOpen:!!(dialog&&dialog.open)};
      })()`);
      report.push({ page: 'interaction-attempt', result: attemptCheck });
      await evalJs(`(function(){var d=document.querySelector('#submit-dialog');if(d&&d.open)d.close();})()`);
    }

    // Admin section
    await login('admin', 'admin123');
    await auditPage('admin-dashboard', '/admin');
    await auditPage('admin-content', '/admin/content');
    await auditPage('admin-files', '/admin/files');
    await auditPage('admin-exams', '/admin/exams');
    await auditPage('admin-exam-edit', '/admin/exams/1/edit', `document.querySelectorAll('.q-builder').length > 0`);
    await auditPage('admin-attempts', '/admin/attempts');
    await auditPage('admin-review', '/admin/attempt/1');
    await auditPage('admin-students', '/admin/students');
    await auditPage('admin-reports', '/admin/reports');
    await auditPage('admin-settings', '/admin/settings');

    // Admin interactions
    await nav('/admin/exams/1/edit');
    const builderCheck = await evalJs(`(function(){
      var builder=document.querySelector('#question-builder');
      var before=document.querySelectorAll('.q-builder').length;
      var addBtn=document.querySelector('[data-add-kind="truefalse"]');
      if(addBtn)addBtn.click();
      var after=document.querySelectorAll('.q-builder').length;
      var last=builder&&builder.lastElementChild;
      var textField=last&&last.querySelector('[data-text]');
      if(textField){textField.value='سؤال فحص آلي';textField.dispatchEvent(new Event('input',{bubbles:true}));}
      var count=document.querySelector('[data-summary-count]');
      var points=document.querySelector('[data-summary-points]');
      return {before:before,after:after,cards:after,summaryCount:count?count.textContent:null,summaryPoints:points?points.textContent:null,tf:!!(last&&last.querySelector('[data-tf]')),jsonField:!!document.querySelector('#questions-json')};
    })()`);
    report.push({ page: 'interaction-builder', result: builderCheck });

    await nav('/admin/files');
    const stageSync = await evalJs(`(function(){
      var forms=Array.from(document.querySelectorAll('form'));
      var form=forms.find(function(f){return f.querySelector('select[name="stage_id"]') && f.querySelector('select[name="unit_id"]');});
      var stage=form&&form.querySelector('select[name="stage_id"]');
      var unit=form&&form.querySelector('select[name="unit_id"]');
      if(!stage||!unit)return {ok:false,forms:forms.length};
      var initial={stage:stage.value,unit:unit.value,visible:Array.from(unit.options).filter(o=>!o.hidden).length};
      var target=Array.from(stage.options).find(o=>o.value!==stage.value);
      if(target){stage.value=target.value;stage.dispatchEvent(new Event('change',{bubbles:true}));}
      var after=Array.from(unit.options).filter(o=>!o.hidden).length;
      return {ok:true,initial:initial,target:target?target.value:null,afterVisible:after,stages:stage.options.length,units:unit.options.length};
    })()`);
    report.push({ page: 'interaction-stage-sync', result: stageSync });

    // Page-level console exceptions
    const exceptions = cdp.events.filter((e) => e.method === 'Runtime.exceptionThrown');
    report.push({ page: 'console', exceptions: exceptions.map((e) => e.params.exceptionDetails.text) });

    fs.writeFileSync(path.join(OUT, 'audit.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    cdp.close();
  } finally {
    edge.kill();
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
