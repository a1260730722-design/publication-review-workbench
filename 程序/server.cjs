'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn, execFile } = require('node:child_process');
const { Store, text, now, documentSummary } = require('./store.cjs');
const { AI } = require('./ai.cjs');
const { Workbench } = require('./workbench.cjs');
const { parseFile, fetchDocument } = require('./ingest.cjs');
const engine = require('./engine.cjs');
const { getTemplate, templateFilePath, templateSummaries, directReviewModeList, getDirectReviewMode } = require('./templates.cjs');

const APP_ID = 'campus-publication-review-v2';

const ADMIN_ROUTES = new Set([
  'POST /api/document',
  'POST /api/document/delete',
  'POST /api/link/parse',
  'POST /api/webpage/preview',
  'POST /api/rule',
  'POST /api/rule/delete',
  'POST /api/rule/toggle',
  'POST /api/ai/settings',
  'POST /api/ai/test',
  'POST /api/ai/web-test',
  'POST /api/ai/extract',
  'POST /api/ai/direct-review/prompt',
  'POST /api/pack/preview',
  'POST /api/pack/import',
  'POST /api/maintenance/profile',
  'POST /api/maintenance/note',
  'POST /api/workbench/document',
  'POST /api/workbench/resume',
  'POST /api/workbench/pause',
  'POST /api/workbench/batch-decide',
  'POST /api/workbench/start',
  'POST /api/workbench/refine',
  'POST /api/workbench/cancel',
  'POST /api/workbench/decide',
  'POST /api/workbench/archive'
]);

async function readJSON(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 28 * 1024 * 1024) throw new Error('提交内容超过28MB上限'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('提交的数据格式无效'); }
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ba = Buffer.from(a, 'utf8'), bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function createApp(options = {}) {
  const cloudMode = options.cloud !== undefined ? !!options.cloud : (process.env.CLOUD_MODE === '1' || !!process.env.PORT);
  const dataDir = options.dataDir || (process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..', '用户数据'));
  const store = new Store(dataDir, options.seed !== false), ai = new AI(store, { allowTest: options.allowTestAI });
  const workbench = new Workbench(store, ai);

  const token = crypto.randomBytes(32).toString('hex');
  const configuredAdminPass = (options.adminPasscode ?? process.env.ADMIN_PASSCODE ?? '').trim();
  const generatedAdminPass = cloudMode && !configuredAdminPass ? crypto.randomBytes(12).toString('base64url') : '';
  const adminPass = configuredAdminPass || generatedAdminPass;
  const memberPass = (options.memberPasscode ?? process.env.MEMBER_PASSCODE ?? '').trim();
  const signingSecret = crypto.createHash('sha256')
    .update('campus-review-session:' + (process.env.APP_SECRET || adminPass || token))
    .digest();

  let origin = '', closing = false;
  const loginAttempts = new Map();
  let globalLoginAttempts = [];

  const cookieName = () => cloudMode ? 'review_cloud_session' : 'review_' + new URL(origin).port;
  const json = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };

  function signSession(role) {
    const payload = Buffer.from(JSON.stringify({
      r: role,
      c: crypto.randomBytes(16).toString('hex'),
      exp: Date.now() + 7 * 24 * 3600 * 1000
    })).toString('base64url');
    const sig = crypto.createHmac('sha256', signingSecret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  function verifyCloudCookie(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const dot = raw.indexOf('.');
    if (dot <= 0) return null;
    const payload = raw.slice(0, dot), sig = raw.slice(dot + 1);
    const expected = crypto.createHmac('sha256', signingSecret).update(payload).digest('base64url');
    if (!safeEqual(sig, expected)) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!['admin', 'member'].includes(data.r) || !data.c || Date.now() > data.exp) return null;
      return { role: data.r, csrf: data.c };
    } catch { return null; }
  }

  function readCookie(req, name) {
    const m = new RegExp('(?:^|;\\s*)' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]+)').exec(req.headers.cookie || '');
    return m ? m[1] : '';
  }

  function getSession(req) {
    const raw = readCookie(req, cookieName());
    if (!cloudMode) return raw === token ? { role: 'admin', csrf: token } : null;
    return verifyCloudCookie(raw);
  }

  function requestOrigin(req) {
    if (!cloudMode) return origin;
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    return host ? `${proto}://${host}` : origin;
  }

  function checkLoginRate(req) {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
    const t = Date.now();
    // 1) 全站总限流兜底（防伪造 X-Forwarded-For 绕过单 IP 限制）
    globalLoginAttempts = globalLoginAttempts.filter(x => t - x < 60000);
    if (globalLoginAttempts.length >= 60) throw new Error('当前登录验证过于频繁，请 1 分钟后再试');
    // 2) 定期清理过期 IP 记录，防止长期运行内存膨胀
    if (loginAttempts.size > 500) {
      for (const [k, v] of loginAttempts) {
        const fresh = v.filter(x => t - x < 60000);
        if (fresh.length) loginAttempts.set(k, fresh); else loginAttempts.delete(k);
      }
      if (loginAttempts.size > 1000) loginAttempts.clear();
    }
    const list = (loginAttempts.get(ip) || []).filter(x => t - x < 60000);
    if (list.length >= 20) throw new Error('尝试过于频繁，请 1 分钟后再试');
    list.push(t);
    loginAttempts.set(ip, list);
    globalLoginAttempts.push(t);
  }

  const state = (session) => ({
    appId: APP_ID,
    version: '2.7.0',
    title: '应用经济学院团委宣传部审校工作台',
    cloudMode,
    role: session.role,
    csrf: session.csrf,
    actor: store.actor(),
    documents: store.list('documents').map(documentSummary),
    rules: store.allRules(),
    disabled: store.disabled(),
    ai: ai.config(),
    checklist: engine.checklist,
    reviews: store.list('reviews').map(r => ({ id: r.id, title: r.title, saved: r.saved, count: r.findings.length })),
    templates: templateSummaries(),
    directReviewModes: directReviewModeList(store.get('settings', 'directReviewPrompts') || {}),
    dataDir: cloudMode && session.role !== 'admin' ? '云端托管存储' : dataDir
  });

  const routes = {
    'POST /api/document': async b => store.saveDocument(b),
    'POST /api/document/delete': async b => { store.deleteDocument(text(b.id, 80, '资料编号', true)); return { ok: true }; },
    'POST /api/file/parse': async b => { const name = text(b.name, 250, '文件名', true); if (typeof b.data !== 'string' || b.data.length > 17 * 1024 * 1024) throw new Error('文件过大'); return parseFile(name, Buffer.from(b.data, 'base64')); },
    'POST /api/link/parse': async b => fetchDocument(text(b.url, 2048, '资料链接', true)),
    'POST /api/rule': async b => store.saveRule(b),
    'POST /api/rule/delete': async b => ({ ok: true, ...store.deleteRule(text(b.id, 80, '规则编号', true)) }),
    'POST /api/rule/toggle': async b => store.toggleRule(text(b.id, 80, '规则编号', true), !!b.disabled),
    'POST /api/scan': async b => ({ findings: store.scan(b.text) }),
    'POST /api/context': async b => { text(b.text, 50000, '稿件', true); return ai.reviewContext(b.text); },
    'POST /api/ai/settings': async b => { if (workbench.snapshot().busyJobId) throw new Error('正在搜集规则，请先完成或取消，再修改接口设置'); return ai.save(b); },
    'POST /api/ai/test': async () => ai.test(),
    'POST /api/ai/web-test': async () => ai.webTest(),
    'POST /api/ai/review': async b => ai.review(b.text),
    'POST /api/ai/context-rules-review': async b => ai.contextRulesReview(b.text),
    'POST /api/ai/direct-review': async b => ai.directReview(b.text, b.mode, b.prompt, b.skipTerms),
    'POST /api/ai/direct-review/prompt': async b => {
      const mode = getDirectReviewMode(b.mode);
      const saved = { ...(store.get('settings', 'directReviewPrompts') || {}) };
      const next = b.reset ? '' : text(typeof b.prompt === 'string' ? b.prompt : '', 8000, '审稿提示词');
      if (!next || next === mode.defaultPrompt) delete saved[mode.id];
      else saved[mode.id] = next;
      store.put('settings', 'directReviewPrompts', saved);
      store.audit('维护审稿提示词', { note: `${mode.label}：${!next || next === mode.defaultPrompt ? '已恢复默认提示词' : '已更新自定义提示词'}` });
      return { directReviewModes: directReviewModeList(saved) };
    },
    'POST /api/ai/extract': async b => ai.extract(text(b.id, 80, '资料编号', true), b.section),
    'POST /api/pack/preview': async b => store.importPack(b, false),
    'POST /api/pack/import': async b => store.importPack(b, true),
    'POST /api/maintenance/profile': async b => store.setActor(b.actor),
    'POST /api/maintenance/note': async b => { const actor = text(b.actor, 60, '维护者姓名', true); return store.audit('维护备注', { actor, note: text(b.note, 2000, '维护说明', true) }); },
    'POST /api/webpage/preview': async b => { const { readWebPage } = require('./webpage.cjs'); const r = await readWebPage(text(b.url, 2048, '网页地址', true), ai); return { title: r.title, text: r.content, url: r.url, archive: r.archive, publisher: '', published: '', status: 'pending', note: '网页本地存档；请核对正文完整性、发布单位及现行版本。' }; },
    'POST /api/webpage/extract': async b => {
      const doc = await fetchDocument(text(b.url, 2048, '网页地址', true));
      return { title: doc.title || '', publisher: doc.publisher || '', url: doc.url || '', text: String(doc.text || '').slice(0, 50000) };
    },
    'POST /api/workbench/document': async b => workbench.startDocument(b),
    'POST /api/workbench/resume': async b => workbench.resumeDocument(b),
    'POST /api/workbench/pause': async b => workbench.pause(text(b.id, 80, '任务编号', true)),
    'POST /api/workbench/batch-decide': async b => workbench.batchDecide(b),
    'POST /api/workbench/start': async b => workbench.start(b),
    'POST /api/workbench/refine': async b => workbench.startRefine(b),
    'POST /api/workbench/cancel': async b => workbench.cancel(text(b.id, 80, '任务编号', true)),
    'POST /api/workbench/decide': async b => workbench.decide(b),
    'POST /api/workbench/archive': async b => workbench.archive(b),
    'POST /api/review/save': async b => {
      if (!Array.isArray(b.findings) || b.findings.length > 3000 || !b.decisions || typeof b.decisions !== 'object') throw new Error('审校记录格式无效');
      text(b.text, 50000, '稿件', true);
      const title = text(b.title || '未命名审校', 200, '记录标题');
      const id = typeof b.id === 'string' && /^[\w-]{1,80}$/.test(b.id) ? b.id : crypto.randomUUID();
      if (!store.get('reviews', id) && store.list('reviews').length >= 200) throw new Error('最多保留200份审校记录，请先删除不需要的记录');
      const record = { id, title, text: b.text, findings: b.findings, decisions: b.decisions, saved: now(), aiNote: String(b.aiNote || '').slice(0, 3000) };
      store.put('reviews', id, record); return { id };
    },
    'POST /api/review/delete': async b => { store.remove('reviews', text(b.id, 80, '记录编号', true)); return { ok: true }; },
    'POST /api/shutdown': async () => {
      if (cloudMode) throw new Error('云端模式下不支持从网页关闭服务');
      setTimeout(close, 300).unref();
      return { ok: true };
    }
  };

  const staticFiles = {
    '/': ['public/index.html', 'text/html'],
    '/app.js': ['public/app.js', 'text/javascript'],
    '/direct-review.js': ['public/direct-review.js', 'text/javascript'],
    '/direct-review.css': ['public/direct-review.css', 'text/css'],
    '/theme-vscode.css': ['public/theme-vscode.css', 'text/css'],
    '/theme-vscode.js': ['public/theme-vscode.js', 'text/javascript'],
    '/view-state.js': ['public/view-state.js', 'text/javascript'],
    '/style.css': ['public/style.css', 'text/css'],
    '/readability.css': ['public/readability.css', 'text/css'],
    '/clipper-guide.png': ['public/clipper-guide.png', 'image/png'],
    '/engine.js': ['engine.cjs', 'text/javascript']
  };

  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      if (!cloudMode && req.headers.host !== new URL(origin).host) return json(res, { error: '访问地址不符' }, 403);
      const reqOrigin = requestOrigin(req);
      const u = new URL(req.url, reqOrigin);

      if (req.method === 'GET' && u.pathname === '/api/health') return json(res, { appId: APP_ID, ok: true, cloudMode });
      if (req.method === 'GET' && u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }

      if (!cloudMode && req.method === 'GET' && u.pathname === '/launch/' + token) {
        res.writeHead(302, { Location: '/', 'Set-Cookie': `${cookieName()}=${token}; HttpOnly; SameSite=Lax; Path=/` });
        return res.end();
      }

      if (cloudMode) {
        if (req.method === 'GET' && staticFiles[u.pathname]) {
          const [file, type] = staticFiles[u.pathname];
          res.writeHead(200, { 'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type });
          return res.end(fs.readFileSync(path.join(__dirname, file)));
        }
        if (req.method === 'GET' && u.pathname === '/api/auth/status') {
          const s = getSession(req);
          return json(res, { cloudMode: true, authenticated: !!s, role: s?.role || null, hasMemberPass: !!memberPass });
        }
        if (req.method === 'POST' && u.pathname === '/api/auth/login') {
          checkLoginRate(req);
          const b = await readJSON(req);
          const code = typeof b.passcode === 'string' ? b.passcode.trim() : '';
          let role = null;
          if (adminPass && safeEqual(code, adminPass)) role = 'admin';
          else if (memberPass && safeEqual(code, memberPass)) role = 'member';
          if (!role) return json(res, { error: '口令不正确，请向宣传部管理员确认访问口令' }, 401);
          const signed = signSession(role);
          const secureFlag = reqOrigin.startsWith('https://') ? '; Secure' : '';
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Set-Cookie': `${cookieName()}=${signed}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${secureFlag}`
          });
          return res.end(JSON.stringify({ ok: true, role }));
        }
        if (req.method === 'POST' && u.pathname === '/api/auth/logout') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Set-Cookie': `${cookieName()}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`
          });
          return res.end(JSON.stringify({ ok: true }));
        }
      }

      const session = getSession(req);
      if (!session) {
        return json(res, { error: cloudMode ? '请先输入部门口令登录' : '软件会话未授权，请双击启动器重新打开', authRequired: cloudMode }, cloudMode ? 401 : 403);
      }

      if (req.method !== 'GET') {
        const expectedOrigin = cloudMode ? reqOrigin : origin;
        const originHeader = req.headers.origin;
        const originOk = !cloudMode ? (originHeader === expectedOrigin) : (!originHeader || originHeader === expectedOrigin);
        if (req.headers['x-review-token'] !== session.csrf || !originOk) {
          return json(res, { error: '请求来源校验失败，请刷新页面后重试' }, 403);
        }
      }

      if (req.method === 'GET') {
        if (u.pathname === '/api/state') return json(res, state(session));
        if (u.pathname === '/api/workbench') return json(res, workbench.snapshot());
        if (u.pathname === '/api/workbench/job') return json(res, workbench.job(text(u.searchParams.get('id') || '', 80, '任务编号', true)));
        if (u.pathname === '/api/maintenance') return json(res, { logs: store.list('maintenance'), actor: store.actor() });
        if (u.pathname === '/api/search') {
          const q = text(u.searchParams.get('q') || '', 100, '检索文字').toLowerCase();
          return json(res, { documents: store.list('documents').filter(d => !q || (d.title + '\n' + d.publisher + '\n' + d.text).toLowerCase().includes(q)).map(({ text: body, ...d }) => {
            const at = body.toLowerCase().indexOf(q);
            d = documentSummary({ ...d, text: body });
            return { ...d, length: body.length, excerpt: at >= 0 && q ? body.slice(Math.max(0, at - 30), at + 100) : '' };
          }) });
        }
        if (u.pathname === '/api/document/original') { const d = store.get('documents', u.searchParams.get('id') || ''); if (!d?.archive) throw new Error('本资料没有保存网页原件'); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': "attachment; filename=original; filename*=UTF-8''" + encodeURIComponent(d.archive.name) }); return res.end(Buffer.from(d.archive.raw, 'base64')); }
        if (u.pathname === '/api/document') { const d = store.get('documents', u.searchParams.get('id') || ''); if (!d) throw new Error('资料不存在'); return json(res, d); }
        if (u.pathname === '/api/template') { const t = getTemplate(u.searchParams.get('id') || ''); if (!t) throw new Error('规范模板不存在'); return json(res, { ...t, downloadUrl: '/api/template/download?id=' + encodeURIComponent(t.id) }); }
        if (u.pathname === '/api/template/download') {
          const t = getTemplate(u.searchParams.get('id') || ''); if (!t) throw new Error('规范模板不存在');
          const fp = templateFilePath(t); if (!fs.existsSync(fp)) throw new Error('模板原件文件缺失');
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': "attachment; filename=template; filename*=UTF-8''" + encodeURIComponent(t.fileName) });
          return res.end(fs.readFileSync(fp));
        }
        if (u.pathname === '/api/review') { const r = store.get('reviews', u.searchParams.get('id') || ''); if (!r) throw new Error('记录不存在'); return json(res, r); }
        if (u.pathname === '/api/pack/export') {
          if (session.role !== 'admin') return json(res, { error: '需要管理员口令才能导出资料包' }, 403);
          return json(res, store.exportPack());
        }
        if (staticFiles[u.pathname]) { const [file, type] = staticFiles[u.pathname]; res.writeHead(200, { 'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type }); return res.end(fs.readFileSync(path.join(__dirname, file))); }
      }

      const routeKey = req.method + ' ' + u.pathname;
      const handler = routes[routeKey];
      if (!handler) return json(res, { error: '未找到该操作' }, 404);
      if (ADMIN_ROUTES.has(routeKey) && session.role !== 'admin') {
        return json(res, { error: '当前为部员模式，此维护操作需要管理员口令' }, 403);
      }
      return json(res, await handler(await readJSON(req)));
    } catch (e) { if (!res.headersSent) json(res, { error: (e.message || '操作失败').slice(0, 500) }, 400); else res.end(); }
  });

  server.requestTimeout = 180000;
  async function listen(port = 0, host = cloudMode ? '0.0.0.0' : '127.0.0.1') {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
    const actualPort = server.address().port;
    origin = `http://127.0.0.1:${actualPort}`;
    return { origin, token, url: cloudMode ? origin : (origin + '/launch/' + token), cookieName: cookieName(), port: actualPort, cloudMode };
  }
  async function close() { if (closing) return; closing = true; await workbench.close(); await new Promise(r => server.close(r)); store.close(); options.onClose?.(); }
  return { server, store, ai, workbench, listen, close, state, generatedAdminPass };
}

function openBrowser(url) { const p = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true }); p.on('error', () => {}); p.unref(); }

async function legacyOwner(pid, lockFile) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch { return false; }
  if (process.platform !== 'win32') throw new Error('旧实例仍可能运行，暂不改动运行锁；请正常退出旧实例后重试');
  const literal = s => "'" + s.replace(/'/g, "''") + "'";
  const ps = `$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}';if(-not $p){'false';exit};if(-not $p.ExecutablePath){throw 'process identity unavailable'};$exe=${literal(process.execPath)};$script=${literal(path.resolve(__filename))};$same=$p.ExecutablePath -ieq $exe -and $p.CommandLine -like ('*'+$script+'*');$created=([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds();if($created -gt ${Math.ceil(fs.statSync(lockFile).mtimeMs) + 2000}){$same=$false};if($same){'true'}else{'false'}`;
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  let stdout; try { stdout = await new Promise((resolve, reject) => execFile(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { windowsHide: true, timeout: 7000, encoding: 'utf8' }, (e, out) => e ? reject(e) : resolve(out))); }
  catch { throw new Error('无法核实旧运行进程身份，已保留运行记录，请稍后重试'); }
  if (!['true', 'false'].includes(stdout.trim())) throw new Error('旧运行进程身份校验未完成，未改动运行记录');
  return stdout.trim() === 'true';
}

async function main() {
  const cloudMode = process.env.CLOUD_MODE === '1' || !!process.env.PORT;
  const at = process.argv.indexOf('--data');
  const dataDir = at >= 0 ? path.resolve(process.argv[at + 1]) : (process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.resolve(__dirname, '..', '用户数据'));
  fs.mkdirSync(dataDir, { recursive: true });

  if (cloudMode) {
    const port = Number(process.env.PORT) || 7860;
    const host = process.env.HOST || '0.0.0.0';
    const app = createApp({ dataDir, cloud: true });
    await app.listen(port, host);
    console.log(`[CloudMode] 审校工作台已启动: http://${host}:${port}`);
    if (app.generatedAdminPass) {
      console.log(`[CloudMode] 未配置 ADMIN_PASSCODE，已生成本次运行临时随机管理员口令：${app.generatedAdminPass}（建议在云端环境变量中固定设置 ADMIN_PASSCODE 与 MEMBER_PASSCODE）`);
    } else if (!process.env.MEMBER_PASSCODE) {
      console.log('[CloudMode] 提示：未配置 MEMBER_PASSCODE，当前仅开放管理员口令登录。');
    }
    const shutdown = () => app.close().finally(() => process.exit(0));
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
    return;
  }

  const stateFile = path.join(dataDir, '运行信息.json'), lockFile = path.join(dataDir, '运行锁');
  const existing = async () => {
    try {
      const info = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (/^http:\/\/127\.0\.0\.1:\d+$/.test(info.origin) && /^[a-f0-9]{64}$/.test(info.token)) {
        const r = await fetch(info.origin + '/api/health', { headers: { Cookie: `${info.cookieName || 'review_session'}=${info.token}` }, signal: AbortSignal.timeout(600) });
        if ((await r.json()).appId === APP_ID) return info;
      }
    } catch {}
    return null;
  };
  const reopen = info => { if (process.argv.includes('--open') && process.env.REVIEW_NO_BROWSER !== '1') openBrowser(info.origin + '/launch/' + info.token); };
  const prior = await existing(); if (prior) { reopen(prior); return; }

  const tag = crypto.createHash('sha256').update(fs.realpathSync(dataDir).toLowerCase()).digest('hex').slice(0, 32);
  const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\campus-review-' + tag : path.join(dataDir, '.instance.sock');
  const guard = net.createServer(socket => socket.destroy());
  try { await new Promise((resolve, reject) => { guard.once('error', reject); guard.listen(pipe, resolve); }); }
  catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    for (let i = 0; i < 20; i++) { const info = await existing(); if (info) { reopen(info); return; } await new Promise(r => setTimeout(r, 150)); }
    throw new Error('已有审校工具正在启动或暂未响应，未新建数据库进程；请稍后重试');
  }
  let ownsFiles = false;
  const cleanup = () => { if (!ownsFiles) return; for (const f of [stateFile, lockFile]) try { const value = JSON.parse(fs.readFileSync(f, 'utf8')); if (value.pid === process.pid) fs.unlinkSync(f); } catch {} };
  process.once('exit', cleanup);
  try {
    if (fs.existsSync(lockFile)) {
      const raw = fs.readFileSync(lockFile, 'utf8').trim(); let old; try { old = JSON.parse(raw); } catch { throw new Error('旧运行锁无法识别，已保留文件，未打开数据库'); }
      if (old?.format !== 'pipe-v1' && await legacyOwner(Number(typeof old === 'number' ? old : old?.pid), lockFile)) throw new Error('检测到旧版审校进程仍在运行但暂未响应，未打开第二个数据库进程');
    }
    if (fs.existsSync(stateFile) || fs.existsSync(lockFile)) {
      const backup = path.join(dataDir, '启动残留备份', Date.now() + '-' + process.pid); fs.mkdirSync(backup, { recursive: true });
      for (const f of [stateFile, lockFile]) if (fs.existsSync(f)) fs.copyFileSync(f, path.join(backup, path.basename(f)));
    }
    fs.writeFileSync(lockFile, JSON.stringify({ format: 'pipe-v1', pid: process.pid, started: now() }), { mode: 0o600 }); ownsFiles = true;
    const app = createApp({ dataDir, cloud: false, onClose: () => { cleanup(); guard.close(); } });
    const preferredPort = Number(process.env.LOCAL_PORT) || 17680;
    let info;
    try { info = await app.listen(preferredPort); }
    catch (err) { if (err.code !== 'EADDRINUSE') throw err; info = await app.listen(0); }
    fs.writeFileSync(stateFile, JSON.stringify({ ...info, pid: process.pid, lockFormat: 'pipe-v1' }), { mode: 0o600 });
    if (process.argv.includes('--open') && process.env.REVIEW_NO_BROWSER !== '1') openBrowser(info.url);
    if (process.argv.includes('--preview')) console.log(info.url);
  } catch (e) { cleanup(); guard.close(); throw e; }
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = { createApp, APP_ID };
