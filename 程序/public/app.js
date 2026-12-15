'use strict';
const $ = id => document.getElementById(id), esc = ReviewEngine.escapeHTML;
let selectedCandidates = new Set(), workbenchFocus = '', documentFocus = '';
const ruleViews = { rules: { q: '', filter: 'all' }, 'context-rules': { q: '', filter: 'all' } };
const isRulesPage = value => value === 'rules' || value === 'context-rules';
let model, page = 'direct-review', resultTab = 'findings', fileMode = 'source', searchTimer;
function initTheme() {
  const saved = (() => { try { return localStorage.getItem('review_theme') || ''; } catch { return ''; } })();
  const apply = mode => {
    const dark = mode === 'dark';
    const root = document.documentElement;
    root.classList.add('theme-switching');
    root.dataset.theme = dark ? 'dark' : 'light';
    document.querySelectorAll('[data-set-theme]').forEach(btn => {
      const on = btn.dataset.setTheme === (dark ? 'dark' : 'light');
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    try { localStorage.setItem('review_theme', dark ? 'dark' : 'light'); } catch {}
    clearTimeout(apply.timer);
    apply.timer = setTimeout(() => root.classList.remove('theme-switching'), 220);
  };
  apply(saved === 'dark' ? 'dark' : 'light');
  const sw = $('theme-switch');
  if (sw) sw.addEventListener('click', e => {
    const btn = e.target.closest('[data-set-theme]');
    if (btn) apply(btn.dataset.setTheme);
  });
}
initTheme();
const work = { findings: [], decisions: {}, references: [], checked: false, aiNote: '', recordId: null };
const labels = { 'direct-review': '懒人一键审稿', review: '稿件审校', library: '资料库', rules: '离线规则库', 'context-rules': '语境规则库', workbench: '规则工作台', history: '审校记录', settings: '设置与更新', help: '使用教程' };
let workbench = { jobs: [], candidates: [], sites: [], busyJobId: null }, maintenance = { logs: [], actor: '' }, workbenchTab = 'collect', workbenchTimer, workbenchSeq = 0;
const jobLabels = { queued: '等待开始', running: '正在搜集', complete: '搜集完成', completed: '搜集完成', done: '搜集完成', cancelled: '已取消', failed: '搜集未完成', interrupted: '已中断', paused: '已暂停，可继续' };
const candidateLabels = { pending: '待人工审核', approved: '已批准入库', rejected: '已驳回', refined: '已提炼，保留原记录' };
const isJobRunning = job => job && ['queued', 'running', 'cancelling'].includes(job.status);
const dateText = value => { const d = new Date(value); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('zh-CN'); };
function toast(message) { $('toast').textContent = message; $('toast').classList.remove('hidden'); clearTimeout(toast.timer); toast.timer = setTimeout(() => $('toast').classList.add('hidden'), 3500); }
function showCloudLogin(msg = '') {
  const box = $('cloud-login');
  if (!box) return;
  box.classList.remove('hidden');
  $('cloud-login-error').textContent = msg;
  setTimeout(() => $('cloud-passcode')?.focus(), 30);
}
function hideCloudLogin() {
  $('cloud-login')?.classList.add('hidden');
  if ($('cloud-passcode')) $('cloud-passcode').value = '';
  if ($('cloud-login-error')) $('cloud-login-error').textContent = '';
}
function applyRoleUI() {
  const cloud = !!model?.cloudMode;
  const role = model?.role || 'admin';
  const readonly = cloud && role !== 'admin';
  document.body.dataset.cloud = cloud ? '1' : '0';
  document.body.dataset.role = role;
  const badge = $('env-badge');
  if (badge) {
    badge.innerHTML = cloud
      ? `<i></i>云端共享 · ${role === 'admin' ? '管理员模式' : '部员模式'}`
      : '<i></i>本机保存 · AI 按需联网';
  }
  $('quit')?.classList.toggle('hidden', cloud);
  $('cloud-logout')?.classList.toggle('hidden', !cloud);
  for (const el of document.querySelectorAll('.member-readonly-banner')) el.classList.toggle('hidden', !readonly);
  for (const sel of ['#collection-form input, #collection-form textarea, #collection-form select, #collection-form button', '#maintenance-form input, #maintenance-form textarea, #maintenance-form button', '#ai-settings input, #ai-settings select, #ai-settings button']) {
    for (const el of document.querySelectorAll(sel)) el.disabled = readonly;
  }
  if ($('templates-shelf-meta')) $('templates-shelf-meta').textContent = cloud ? '云端内置 · 随时可看可下载' : '本机内置 · 断网可看可下载';
  if ($('archive-intro-text')) $('archive-intro-text').textContent = cloud ? '资料由管理员统一维护，全员实时共享。管理员可选择资料发起“AI 整理全文规则”，审核后全员生效。' : '网页和文件保存在本机，断网也能查看。选择一份资料，点击“AI 整理全文规则”；逐段保存进度，审核后才生效。';
  if ($('key-security-hint')) $('key-security-hint').textContent = cloud ? '密钥由云端后台安全托管，网页端与 GitHub 均不暴露明文。联网测试和搜集均可能产生费用。' : '密钥由 Windows 当前账号加密保存在本机，不会进入资料包或审校报告。换电脑后需重新填写。联网测试和搜集均可能产生费用。';
  if ($('data-save-hint')) $('data-save-hint').textContent = cloud ? '云端免费托管版在休眠重启后可能会还原在线临时改动；长期保留的规则与模板建议同步至 GitHub 仓库。迁至独立云服务器后支持永久持久化存储。' : '资料与规则会直接写入数据库，无需另存 HTML。完整备份时，先退出软件，再复制整个“用户数据”文件夹。';
  if ($('software-update-hint')) $('software-update-hint').textContent = cloud ? '已绑定 GitHub 仓库，推送更新后云端网站会自动重建并同步给全员，无需手动分发安装包。' : '替换“程序”和“运行时”文件夹即可更新功能；保留“用户数据”文件夹。不要在软件运行时替换程序或数据。';
}
async function api(url, body) {
  const options = { headers: {}, credentials: 'same-origin' };
  if (body !== undefined) { options.method = 'POST'; options.headers = { 'Content-Type': 'application/json', ...(model?.csrf ? { 'X-Review-Token': model.csrf } : {}) }; options.body = JSON.stringify(body); }
  let response; try { response = await fetch(url, options); } catch { throw new Error(model?.cloudMode ? '网络连接中断，请刷新页面重试' : '软件连接已断开，请双击启动器重新打开'); }
  const data = await response.json();
  if (response.status === 401 && data.authRequired) { showCloudLogin(); throw Object.assign(new Error(data.error || '请先输入部门口令登录'), { authRequired: true }); }
  if (!response.ok) throw new Error(data.error || '操作失败');
  return data;
}
async function busy(button, fn, message = '处理中…') {
  const old = button.textContent; button.disabled = true; button.textContent = message;
  try { return await fn(); } finally { button.disabled = false; button.textContent = old; }
}
const fullText = () => ($('draft-title').value.trim() ? $('draft-title').value.trim() + '\n\n' : '') + $('draft').value;
function invalidate() { Object.assign(work, { findings: [], decisions: {}, references: [], checked: false, aiNote: '', recordId: null }); renderResults(); $('char-count').textContent = `${fullText().length.toLocaleString()} / 50,000 字`; }
function link(url, label = '查看原始链接 ↗') {
  try { const u = new URL(url); if (!['https:', 'http:'].includes(u.protocol)) return ''; return `<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`; } catch { return ''; }
}
const status = s => `<span class="pill ${esc(s || '')}">${({ approved: '已收录', pending: '待确认', disabled: '已停用' })[s] || esc(s || '')}</span>`;
function navigate(value) {
  clearTimeout(workbenchTimer); workbenchSeq++;
  if (isRulesPage(page)) ruleViews[page] = { q: $('rule-search').value, filter: $('rule-filter').value };
  page = value;
  if (isRulesPage(page)) { $('rule-search').value = ruleViews[page].q; $('rule-filter').value = ruleViews[page].filter; }
  for (const el of document.querySelectorAll('.page')) el.classList.toggle('hidden', el.id !== 'page-' + (isRulesPage(value) ? 'rules' : value));
  for (const el of document.querySelectorAll('[data-page]')) el.classList.toggle('active', el.dataset.page === value);
  $('breadcrumb').textContent = '工作台 / ' + labels[value];
  if (page === 'library') renderLibrary(); if (isRulesPage(page)) renderRules(); if (page === 'history') renderHistory();
  if (page === 'workbench') loadWorkbench().catch(e => showWorkbenchError(e.message));
  window.scrollTo({ top: 0, behavior: 'instant' });
}
async function refresh(clear = false) {
  model = await api('/api/state');
  hideCloudLogin();
  applyRoleUI();
  if (clear) invalidate();
  const approved = model.documents.filter(d => d.status === 'approved').length;
  const active = model.rules.filter(r => !model.disabled.includes(r.id) && (!r.id.startsWith('C_') || (r.status === 'approved' && ruleSourcesReady(r)))), semantic = active.filter(r => r.kind === 'ai').length;
  $('overview').innerHTML = `<div class="stat"><span>生效规则<small>${active.length - semantic} 条离线 · ${semantic} 条 AI 语境</small></span><strong>${active.length}</strong></div><div class="stat"><span>已收录资料<small>仅使用确认后的资料</small></span><strong>${approved}</strong></div><div class="stat"><span>联网 AI<small>${model.ai.hasKey ? '主动发送时才会调用' : '配置后即可辅助审校'}</small></span><strong class="stat-text ${model.ai.hasKey ? 'stat-ok' : 'stat-warn'}">${model.ai.hasKey ? '已配置' : '待配置'}</strong></div>`;
  $('library-badge').textContent = model.documents.filter(d => d.status === 'pending').length || '';
  $('rules-badge').textContent = model.rules.filter(r => r.kind !== 'ai' && r.status === 'pending').length || '';
  $('context-rules-badge').textContent = model.rules.filter(r => r.kind === 'ai' && r.status === 'pending').length || '';
  $('ai-url').value = model.ai.baseURL; $('ai-model').value = model.ai.model; $('ai-tokens').value = model.ai.maxTokens;
  $('ai-key').value = ''; $('clear-key').checked = false; $('key-state').textContent = model.ai.keyFromEnv ? '已通过云端环境变量配置密钥（安全托管，不显示明文）。' : model.ai.hasKey ? '已保存加密密钥；留空可继续使用。' : '尚未配置密钥。';
  $('ai-provider').value = 'deepseek'; $('ai-json').checked = true;
  $('web-url').value = model.ai.web?.baseURL || 'https://api.deepseek.com/v1/tools'; $('web-reuse').checked = model.ai.web?.reuseChatKey !== false;
  $('web-key').value = ''; $('web-clear-key').checked = false; $('web-key-state').textContent = model.ai.web?.hasKey ? '搜索密钥已保存，请联网测试验证。' : '尚未配置可用的搜索密钥；可选用同一聊天密钥。'; renderSearchKey();
  $('data-path').textContent = model.dataDir;
  if (page === 'library') renderLibrary(); if (isRulesPage(page)) renderRules(); if (page === 'history') renderHistory();
  if (typeof window.syncDirectReviewModes === 'function') window.syncDirectReviewModes();
  if (page === 'workbench') await loadWorkbench();
}
function empty(title, note, symbol = '—') { return `<div class="empty"><div><div class="empty-symbol">${esc(symbol)}</div><strong>${esc(title)}</strong>${esc(note)}</div></div>`; }
function ruleSourcesReady(r) { return (!r.sourceId || model.documents.some(d=>d.id===r.sourceId&&d.status==='approved')) && (r.citations || []).every(c=>model.documents.some(d=>d.id===c.sourceId&&d.status==='approved')); }
function sourceBlocks(items) {
  const groups=new Map();
  for(const c of items){const key=c.sourceId||c.id||JSON.stringify([c.url,c.title,c.publisher,c.version,c.published]);if(!groups.has(key))groups.set(key,{...c,quotes:[]});const g=groups.get(key);if(c.evidence&&!g.quotes.includes(c.evidence))g.quotes.push(c.evidence);}
  return `<div class="source-stack">${[...groups.values()].map(c=>`<section class="candidate-source"><div class="source-heading"><span class="source-label">出处</span><strong>${esc(c.title || '依据材料')}</strong></div><div class="source-links">${link(c.url,'打开原文 ↗')}<span class="meta">${esc(c.publisher || '来源待核对')} · ${c.quotes.length} 段依据</span></div><details class="source-details"><summary>展开依据原文与版本</summary><p class="meta">日期/版本待核对：${esc(c.version || c.published || '未确认')}</p>${c.quotes.map((q,i)=>`<blockquote><span class="quote-number">依据 ${i+1}</span>${esc(q)}</blockquote>`).join('')||'<p class="hint">尚未提供原文依据。</p>'}</details></section>`).join('')}</div>`;
}
function hasWordPair(r) { return r.concrete === true && !!r.replacement; }
function ruleExpression(r) {
  if(r.kind==='ai'&&!r.concrete)return `<h2 class="rule-topic">${esc(r.find||r.name)}</h2><p class="execution-note">需结合适用条件判断，不能见词就替换</p>`;
  return `<div class="word-comparison" aria-label="文字对照"><h2 class="sr-only">${esc(r.find||r.name)} → ${esc(r.replacement||'按语境与实际规范核对')}</h2><div class="word-side word-before"><span>${r.kind==='ai'||!r.replacement?'待核对表述 A':'待改文字 A'}</span><strong>${esc(r.find||r.name)}</strong></div><span class="word-arrow" aria-hidden="true">→</span><div class="word-side word-after"><span>${!r.replacement?'人工核查':r.kind==='ai'?'符合条件时建议 B':'建议写法 B'}</span><strong>${esc(r.replacement||'按语境与实际规范核对')}</strong>${!r.replacement?'<small>没有统一替换，核实后决定保留或改写</small>':''}</div></div>`;
}
function candidateSources(c) { return sourceBlocks(c.citations?.length ? c.citations : [c]); }
function ruleSources(r) { return sourceBlocks(r.citations?.length ? r.citations.map(c=>({...model.documents.find(d=>d.id===c.sourceId),evidence:c.evidence})) : [{ title:r.source?.label,url:r.source?.url,evidence:r.evidence }]); }
function renderResults() {
  const pending = work.findings.filter(f => !work.decisions[f.key]).length;
  $('result-count').textContent = work.checked ? `${pending} 项待处理 / ${work.findings.length} 项` : '等待检查';
  $('result-count').classList.toggle('pending', work.checked && pending > 0);
  $('result-count').classList.toggle('approved', work.checked && pending === 0);
  $('ai-note').textContent = work.aiNote; $('ai-note').classList.toggle('hidden', !work.aiNote);
  for (const b of document.querySelectorAll('[data-result]')) b.classList.toggle('active', b.dataset.result === resultTab);
  if (resultTab === 'preview') {
    if (!work.checked) { $('result-body').innerHTML = empty('先检查，再核对修改', '采纳建议后，可在这里查看与复制修改后的文字。'); return; }
    let revised; try { revised = ReviewEngine.revised(fullText(), work.findings, work.decisions); } catch (e) { $('result-body').textContent = e.message; return; }
    $('result-body').innerHTML = `<button class="text-button" data-action="copy-preview">复制预览文字</button><div class="preview-text">${esc(revised)}</div>`; return;
  }
  if (resultTab === 'references') {
    $('result-body').innerHTML = work.references.length ? work.references.map(r => `<article class="reference"><h3>${esc(r.ref || '')} · ${esc(r.title)}</h3><p>${esc(r.publisher || '发布单位未填写')} · ${esc(r.published || '日期未填写')}　${link(r.url)}</p><details><summary>查看本次使用的原文片段</summary><blockquote>${esc(r.text || r.quote)}</blockquote></details></article>`).join('') : empty('尚无本次引用资料', '准备 AI 审校后，这里会展示检索到的资料片段。'); return;
  }
  if (!work.findings.length) { $('result-body').innerHTML = work.checked ? empty('本次未发现匹配的问题', '仍需核对事实、引文语境及未被规则覆盖的内容。', '✓') : empty('等一篇待校的稿件', '离线检查负责确定的文字问题，AI 辅助核对资料和语境。', '校'); return; }
  $('result-body').innerHTML = work.findings.map(f => {
    const decision = work.decisions[f.key] || '', label = { accepted: '已采纳', ignored: '已忽略', verified: '已核实' }[decision];
    const citationHTML = f.citations?.length ? f.citations.map(c => `<div><strong>${esc(c.title)}</strong> ${link(c.url)}<blockquote>${esc(c.quote)}</blockquote></div>`).join('') : `${esc(f.source?.label || '维护者整理')} ${link(f.source?.url)}<p>${esc(f.scope || '')}</p>`;
    return `<article class="finding ${decision}"><div class="finding-top"><span>${esc(f.category)} · ${esc(f.id)}${Number.isInteger(f.start) ? ' · 第' + (fullText().slice(0, f.start).split('\n').length) + '行' : ''}</span><span>${label || (f.id === 'AI' ? '人工判断语境' : f.replacement === null ? '请核实' : '修改建议')}</span></div><div class="finding-words"><del>${esc(f.original)}</del>${f.replacement !== null ? `<span>→</span><ins>${esc(f.replacement)}</ins>` : ''}</div><p>${esc(f.reason)}</p><details><summary>查看依据与适用范围</summary>${citationHTML}</details><div class="finding-actions">${decision ? `<button data-action="decision" data-decision="" data-key="${esc(f.key)}">撤销处理</button>` : `${f.replacement !== null && Number.isInteger(f.start) ? `<button class="primary" data-action="decision" data-decision="accepted" data-key="${esc(f.key)}">采纳建议</button>` : `<button data-action="decision" data-decision="verified" data-key="${esc(f.key)}">标记已核实</button>`}<button data-action="decision" data-decision="ignored" data-key="${esc(f.key)}">忽略</button>`}${Number.isInteger(f.start) ? `<button class="text-button" data-action="locate" data-key="${esc(f.key)}">定位原文</button>` : ''}</div></article>`;
  }).join('');
}
function renderCollegeTemplates() {
  const wrap = $('college-templates'), sec = $('college-templates-section');
  if (!wrap || !sec) return;
  const list = model?.templates || [];
  sec.classList.toggle('hidden', !list.length);
  wrap.innerHTML = list.map(t => `<article class="panel template-card"><div class="card-top"><span class="pill approved">${esc(t.badge)}</span><span class="meta">${esc(t.department)} · ${esc(t.updated)}</span></div><h3>${esc(t.title)}</h3><p class="template-summary">${esc(t.summary)}</p><ul class="template-highlights">${(t.highlights || []).map(h => `<li>${esc(h)}</li>`).join('')}</ul><div class="card-actions"><button type="button" class="primary" data-action="view-template" data-id="${esc(t.id)}">查看规范与模板</button><a class="template-download" href="${esc(t.downloadUrl)}" download>下载 Word 原件 ↓</a>${t.reviewMode ? `<button type="button" class="text-button" data-action="use-template-review" data-mode="${esc(t.reviewMode)}">按此规范一键审稿 →</button>` : ''}</div></article>`).join('');
}
async function viewTemplate(id) {
  const t = await api('/api/template?id=' + encodeURIComponent(id));
  const body = `<div class="template-modal-meta"><span class="pill approved">${esc(t.badge)}</span><span class="meta">${esc(t.department)} · ${esc(t.updated)} · 原件：${esc(t.fileName)}</span></div><p>${esc(t.summary)}</p><div class="template-modal-tools"><a class="template-download" href="${esc(t.downloadUrl)}" download>下载原版 Word 模板 ↓</a><button type="button" id="copy-template-text">复制规范全文</button>${t.reviewMode ? `<button type="button" class="text-button" id="goto-template-review">去懒人一键审稿使用此规范 →</button>` : ''}</div><pre class="template-preview">${esc(t.content)}</pre>`;
  dialog(t.title, body, async () => {}, '关闭');
  const copyBtn = $('copy-template-text');
  if (copyBtn) copyBtn.onclick = async () => {
    try { await navigator.clipboard.writeText(t.content); toast('规范内容已复制'); }
    catch { toast('浏览器未允许自动复制，请手动选中复制'); }
  };
  const gotoBtn = $('goto-template-review');
  if (gotoBtn) gotoBtn.onclick = () => {
    $('modal').close();
    if (typeof window.setDirectReviewMode === 'function') window.setDirectReviewMode(t.reviewMode);
    navigate('direct-review');
    toast(`已切换到「懒人一键审稿 · ${t.reviewMode === 'college-doc' ? '公文全套' : '新闻稿全套'}」`);
  };
}
let librarySearchSeq = 0;
async function renderLibrary() {
  renderCollegeTemplates();
  const seq = ++librarySearchSeq, query = $('library-search').value.trim(), filter = $('library-filter').value;
  let docs = model.documents;
  if (query) { try { docs = (await api('/api/search?q=' + encodeURIComponent(query))).documents; } catch (e) { toast(e.message); return; } }
  if (seq !== librarySearchSeq) return;
  docs = docs.filter(d => filter === 'all' || d.status === filter);
  const readonly = !!model?.cloudMode && model?.role !== 'admin';
  $('library-list').innerHTML = docs.length ? docs.map(d => `<article class="panel document-card"><div class="card-top"><span class="meta">REFERENCE · ${model?.cloudMode ? '云端资料' : '本机资料'}</span>${status(d.status)}</div><h2>${esc(d.title)}</h2><div class="meta">${esc(d.publisher || '发布单位未填写')}\n${esc(d.published || '日期未填写')} · ${Number(d.length || 0).toLocaleString()} 字</div><p>${esc(d.excerpt || d.note || '请核对资料的版本和适用范围。')}</p>${link(d.url)}${d.archive?`<div class="archive-status"><span class="pill approved">已保存网页快照</span><p class="meta">${esc(d.archive.method)} · ${esc(dateText(d.archive.capturedAt))}</p><a href="/api/document/original?id=${encodeURIComponent(d.id)}" download>下载保存的${esc(d.archive.name.endsWith('.md')?'正文文件':'原始文件')} ↓</a></div>`:''}<div class="card-actions"><button class="text-button" data-action="edit-document" data-id="${esc(d.id)}">${readonly ? '查看资料原文' : '查看 / 编辑 / 确认'}</button>${d.status!=='disabled'?`<button class="primary" data-action="document-fulltext" data-id="${esc(d.id)}">AI 整理全文规则 →</button>`:''}<button class="text-button danger" data-action="delete-document" data-id="${esc(d.id)}">删除</button></div></article>`).join('') : empty('还没有匹配的资料', '可以导入文件，或直接粘贴正文。');
}
function openWebpageImport(){
  dialog('保存网页到资料库',`<p>输入文章地址，先读取并预览，再由你确认保存。保存后可离线查看，或交给 AI 逐段整理全文规则。</p><label>网页地址</label><input name="url" type="url" required placeholder="https://…"><p class="hint">先尝试本机下载；读取不到时尝试已配置的联网读取服务。原始HTML或接口正文会标明保存方式；不会自动下载外链图片和附件。</p>`,async form=>{
    const d=await api('/api/webpage/preview',{url:form.get('url')});
    // Defer opening the preview until the current dialog's submit handler has closed it.
    setTimeout(()=>editDocument(d),0);
  },'读取并预览网页');
}
function documentProgressHTML(j){
  const p=j.progress||{completed:0,total:j.parts?.length||0,characters:0,length:0};
  const percent=p.length?Math.floor(p.characters/p.length*100):0;
  return `<div class="fulltext-progress"><strong>${percent}% <span>全文处理进度</span></strong><progress value="${p.characters}" max="${p.length||1}" aria-label="全文处理进度"></progress><p>已处理 ${p.completed} / ${p.total} 段 · ${Number(p.characters).toLocaleString()} / ${Number(p.length).toLocaleString()} 字</p><p>待审候选 <b>${j.counters?.candidates||0}</b> 条 · 重复跳过 ${j.counters?.duplicates||0} 条 · 复核剔除 ${j.counters?.qualityRejected||0} 条</p><small>进度表示已处理的正文范围，不代表规则已批准或保证没有遗漏。</small></div>`;
}
function documentJobButtons(j){
  return isJobRunning(j)?`<button data-action="pause-document" data-id="${esc(j.id)}">暂停并保存进度</button>`:['paused','failed','interrupted'].includes(j.status)?`<button class="primary" data-action="resume-document" data-id="${esc(j.id)}" ${workbench.busyJobId?'disabled':''}>从进度继续 →</button>`:'';
}
async function startFullDocument(id){
  const d=await api('/api/document?id='+encodeURIComponent(id)),snapshot=await api('/api/workbench');
  const prior=snapshot.jobs.find(j=>j.mode==='document'&&j.documentId===id&&j.documentHash===d.hash);
  if(prior){navigate('workbench');await loadWorkbench();documentFocus=prior.id;renderWorkbench();if(prior.status==='complete'){ $('candidate-job').value=prior.id;$('candidate-filter').value='pending';setWorkbenchTab('candidates');renderCandidates();}else setWorkbenchTab('documents');return;}
  dialog('AI 整理全文规则',`<h3>${esc(d.title)}</h3><p>读取本机保存的全部 ${d.text.length.toLocaleString()} 字，逐段整理具体的“不当表述 → 建议表述”，并保留条件与依据。</p><div class="notice">这会分批调用已配置的 AI 接口并产生费用。每段处理后自动保存，可暂停、退出后继续；不会重新抓取网页。所有候选均需人工审核。</div><label>整理要求（可选）</label><textarea name="instruction" maxlength="3000" rows="3" placeholder="默认完整整理本篇资料中适用于高校团委新闻稿的用语规范，不限定主题。"></textarea><label>维护者姓名</label><input name="actor" value="${esc(maintenance.actor||model.actor||'')}" maxlength="60" required>`,async form=>{
    const actor=await saveActor(form.get('actor'));const j=await api('/api/workbench/document',{id,actor,instruction:form.get('instruction')});documentFocus=j.id;navigate('workbench');setWorkbenchTab('documents');await loadWorkbench();
  },'开始逐段整理全文');
}
function updateBatchSelection(){
  $('selected-count').textContent=`已选 ${selectedCandidates.size} 条`;
  $('candidate-batch-approve').disabled=!selectedCandidates.size;$('candidate-batch-reject').disabled=!selectedCandidates.size;
  const visible=[...document.querySelectorAll('[data-candidate-select]')];$('candidate-select-all').checked=visible.length>0&&visible.slice(0,100).every(x=>selectedCandidates.has(x.dataset.candidateSelect));
}
function batchCandidates(decision){
  const ids=[...selectedCandidates];if(!ids.length)return;
  const versions=Object.fromEntries(ids.map(id=>[id,workbench.candidates.find(c=>c.id===id)?.updated]));
  const approving=decision==='approved';
  dialog(approving?'批准所选候选':'不收录所选候选',`<p>本次选择 <strong>${ids.length}</strong> 条。${approving?'确认后按各条现有类型、适用条件和依据入库。':'处理后保留候选及维护记录。'}</p><label class="check"><input type="checkbox" required>我已逐条核对所选候选及其依据、适用条件</label><label>审核人姓名</label><input name="actor" value="${esc(maintenance.actor||model.actor||'')}" maxlength="60" required><label>审核说明${approving?'（可选）':'（必填）'}</label><textarea name="note" maxlength="1000" ${approving?'':'required'}></textarea>`,async form=>{
    const actor=await saveActor(form.get('actor')),r=await api('/api/workbench/batch-decide',{ids,versions,actor,note:form.get('note'),decision});
    selectedCandidates=new Set(r.results.filter(x=>!x.ok).map(x=>x.id));await refresh(true);
    toast(`已处理 ${r.approved+r.rejected} 条${r.failed?`；${r.failed}条未处理：${r.results.find(x=>!x.ok).error}`:''}`);
  },approving?'人工确认，批准所选':'确认不收录');
}

function renderRules() {
  const q = $('rule-search').value.trim().toLowerCase(), filter = $('rule-filter').value;
  const context = page === 'context-rules';
  $('rule-library-title').textContent = context ? '语境规则库' : '离线规则库';
  $('rule-library-hint').textContent = context ? '仅在联网 AI 审校时使用；按适用条件与依据判断，不参与离线文字替换。待审项不会生效。' : '离线检查按文字或固定搭配匹配；无统一替换的条目只作核查提醒。待审项不会生效。';
  const builtin = $('rule-filter').querySelector('option[value="builtin"]'); builtin.disabled = context;
  if (context && filter === 'builtin') $('rule-filter').value = 'all';
  const rules = ReviewViewState.rulesForPage(model.rules, page).filter(r => (!q || JSON.stringify(r).toLowerCase().includes(q)) && (filter === 'all' || (filter === 'pending' ? r.status === 'pending' : filter === 'custom' ? r.id.startsWith('C_') : filter === 'ai' ? r.kind === 'ai' : !r.id.startsWith('C_'))));
  const readonly = !!model?.cloudMode && model?.role !== 'admin';
  $('rule-list').innerHTML = rules.length ? rules.map(r => {
    const custom = r.id.startsWith('C_'), off = model.disabled.includes(r.id), blocked = custom && (r.status !== 'approved' || !ruleSourcesReady(r));
    return `<article class="panel rule-row"><div>${custom&&r.concrete?ruleExpression(r):`<h2>${esc(r.find ? r.find + (r.kind === 'ai' ? '' : ' → ' + (r.replacement === null ? '人工核实' : r.replacement)) : r.name)}</h2>`}<p>${esc(r.reason || r.scope)}</p><details><summary>依据与适用范围</summary><p>${esc(r.scope)}</p>${r.kind === 'ai' ? '<p>仅供联网 AI 审校按条件判断，不参与离线全文替换。</p>' : ''}${ruleSources(r)}</details><div class="rule-meta"><span>${esc(r.id)} · ${esc(r.category)}</span><span class="pill ${r.kind === 'ai' ? 'semantic' : ''}">${r.kind === 'ai' ? 'AI 语境规则' : custom ? '离线文字规则' : '内置规则'}</span>${custom ? `<span class="pill ${r.status === 'pending' ? 'pending' : 'approved'}">${r.status === 'pending' ? '待审候选' : blocked ? '关联资料未启用' : '已审定'}</span>` : ''}</div></div><div class="rule-controls">${custom ? `<button class="text-button" data-action="edit-rule" data-id="${esc(r.id)}">审阅 / 编辑</button>` : ''}<label class="check"><input type="checkbox" data-toggle-rule="${esc(r.id)}" ${!off && !blocked ? 'checked' : ''} ${blocked || readonly ? 'disabled' : ''}>启用</label></div></article>`;
  }).join('') : empty('没有匹配的规则', '候选规则先核对依据，再设为已审定。');
}
function renderHistory() {
  $('history-list').innerHTML = model.reviews.length ? model.reviews.map(r => `<article class="panel history-card"><span class="meta">${esc(new Date(r.saved).toLocaleString('zh-CN'))}</span><h2>${esc(r.title)}</h2><span class="meta">保存时包含 ${Number(r.count)} 项问题</span><div class="card-actions"><button class="text-button" data-action="open-review" data-id="${esc(r.id)}">继续核对</button><button class="text-button danger" data-action="delete-review" data-id="${esc(r.id)}">删除记录</button></div></article>`).join('') : empty('尚未留存审校记录', '在稿件审校页主动点击“保存记录”后，记录会出现在这里。');
}
function dialog(title, body, submit, label = '保存') {
  const modalElement = $('modal');
  $('modal-title').textContent = title; $('modal-body').innerHTML = body; $('modal-error').textContent = ''; $('modal-submit').textContent = label;
  const cancelBtn = modalElement.querySelector('.modal-actions .close-modal');
  if (cancelBtn) cancelBtn.classList.toggle('hidden', label === '关闭' || label === '关闭详情');
  $('modal-body').querySelectorAll('label:not(.check)').forEach((label, index) => { if (label.control) return; const next = label.nextElementSibling, field = next?.matches('input,textarea,select') ? next : next?.querySelector('input,textarea,select'); if (field) { if (!field.id) field.id = 'modal-field-' + index; label.htmlFor = field.id; } });
  $('modal-form').onsubmit = async e => { e.preventDefault(); $('modal-error').textContent = ''; try { await busy($('modal-submit'), () => submit(new FormData($('modal-form')))); if (modalElement.isConnected) modalElement.close(); } catch (e) { if ($('modal-error')) $('modal-error').textContent = e.message; } };
  if (!$('modal').open) $('modal').showModal();
}
function confirmAction(title, message, fn, label = '确认删除') { dialog(title, `<p>${esc(message)}</p>`, fn, label); }
function editDocument(d = {}) {
  const readonly = !!model?.cloudMode && model?.role !== 'admin';
  if (readonly) {
    const statusLabel = ({ approved: '已收录', pending: '待确认', disabled: '已停用' })[d.status] || d.status || '未知';
    const body = `<div class="template-modal-meta">${status(d.status)}<span class="meta">${esc(d.publisher || '发布单位未填写')} · ${esc(d.published || '日期未填写')} · ${Number((d.text || '').length).toLocaleString()} 字</span></div>${link(d.url)}${d.note ? `<p>${esc(d.note)}</p>` : ''}<pre class="template-preview">${esc(d.text || '')}</pre><p class="hint">当前为部员模式（只读查阅）；如需编辑资料或调整状态，请切换管理员口令。</p>`;
    dialog(d.title || '查看资料原文', body, async () => {}, '关闭');
    return;
  }
  dialog(d.id ? '查看与维护资料' : d.archive ? '核对网页并保存' : '添加资料', `${d.archive?`<div class="notice"><strong>网页已读取，请先核对正文</strong><p>${esc(d.archive.method)} · ${esc(dateText(d.archive.capturedAt))}</p><p>${esc(d.archive.note)}</p></div>`:''}<label>原文出处链接（可选）</label><input name="url" id="source-url" type="url" value="${esc(d.url || '')}" placeholder="记录这份材料的原文地址"><div class="modal-form-row"><div><label>资料标题</label><input name="title" value="${esc(d.title || '')}" maxlength="200" required></div><div><label>发布单位</label><input name="publisher" value="${esc(d.publisher || '')}" maxlength="100" placeholder="按原文填写"></div></div><div class="modal-form-row"><div><label>发布日期 / 版本日期</label><input name="published" value="${esc(d.published || '')}" maxlength="40" placeholder="例如：2023-06-22"></div><div><label>收录状态</label><select name="status"><option value="pending" ${d.status !== 'approved' && d.status !== 'disabled' ? 'selected' : ''}>待确认</option><option value="approved" ${d.status === 'approved' ? 'selected' : ''}>已核对，确认收录</option><option value="disabled" ${d.status === 'disabled' ? 'selected' : ''}>停用，不供检索</option></select></div></div><label>资料正文</label><textarea name="text" class="document-text" maxlength="500000" required>${esc(d.text || '')}</textarea><label>版本、适用范围及备注</label><textarea name="note" maxlength="1000">${esc(d.note || '')}</textarea><p class="hint">请核对正文是否完整；需要搜集网页相关规则时，可在规则工作台提供网页地址。全文规则整理请保存后在资料卡片发起。修改正文会将关联自定义规则退回待审，并停止旧版本的全文整理；同一资料的版本更新直接在此保存。</p>`, async form => { await api('/api/document', { ...Object.fromEntries(form), id: d.id, ...(d.archive?{archive:d.archive}:{}) }); await refresh(true); toast('资料已保存'); });

}
function editRule(r = {}) {
  const options = model.documents.map(d => `<option value="${esc(d.id)}" ${r.sourceId === d.id ? 'selected' : ''}>${esc(d.title)}${d.status === 'approved' ? '' : '（尚未收录）'}</option>`).join('');
  dialog(r.id ? '审阅与编辑规则' : '添加自定义规则', `${ruleKindField(r.kind)}<div class="modal-form-row"><div><label>待查文字 / 规则简称</label><input name="find" maxlength="120" value="${esc(r.find || '')}" required></div><div><label>建议文字（留空仅作提醒）</label><input name="replacement" maxlength="200" value="${esc(r.replacement || '')}"></div></div><label>问题说明</label><textarea name="reason" maxlength="1000">${esc(r.reason || '')}</textarea><label>适用条件与例外</label><textarea name="scope" maxlength="1000">${esc(r.scope || '')}</textarea><label>关联资料</label><select name="sourceId"><option value="">本单位自行制定，不引用官方资料</option>${options}</select><label>依据原文（关联资料时必填，需逐字对应）</label><textarea name="evidence" maxlength="2000">${esc(r.evidence || '')}</textarea><label>审定状态</label><select name="status"><option value="pending" ${r.status !== 'approved' ? 'selected' : ''}>保留为待审候选</option><option value="approved" ${r.status === 'approved' ? 'selected' : ''}>已核对，按所选类型启用</option></select>${r.id ? '<button type="button" class="text-button danger" id="delete-rule">删除这条自定义规则</button>' : ''}`, async form => { const values = Object.fromEntries(form); if (values.kind === 'ai' && !values.scope.trim()) throw new Error('请填写 AI 语境规则的适用条件'); await api('/api/rule', { ...values, replacement: values.replacement || null, id: r.id, category: r.category || '自定义规则' }); await refresh(true); toast('规则已保存'); });
  bindRuleKind();
  if (r.id) $('delete-rule').onclick = () => confirmAction('删除自定义规则', '删除后不再参与检查；关联的已入库候选将恢复待审，可重新审核。原审批记录保留。', async () => { const result = await api('/api/rule/delete', { id: r.id }); await refresh(true); toast(result.reopened ? `规则已删除，${result.reopened}条关联候选已恢复待审` : '规则已删除'); });
}
function ruleKindField(kind = (page === 'context-rules' ? 'ai' : 'literal')) {
  return `<label>执行方式</label><select name="kind" id="rule-kind"><option value="ai" ${kind === 'ai' ? 'selected' : ''}>AI 语境规则 · 按适用条件判断</option><option value="literal" ${kind !== 'ai' ? 'selected' : ''}>离线文字规则 · 出现即按字面提示</option></select><div class="notice" id="rule-kind-note"></div>`;
}
function bindRuleKind() {
  const input = $('rule-kind');
  const update = () => {
    $('rule-kind-note').textContent = input.value === 'ai' ? '只在联网 AI 审校时使用，AI 需结合适用条件、例外与原文判断；离线检查不会逐字触发这条规则。' : '离线检查会匹配待查文字的每一次出现。请选择不依赖身份、引文、上下文的确定错写；适用条件里的说明不会改变字面匹配范围。';
    const scope = $('modal-form').elements.namedItem('scope'); if (scope) scope.required = input.value === 'ai';
    const a=$('modal-form').elements.namedItem('find'),b=$('modal-form').elements.namedItem('replacement');
    if(a){a.labels[0].textContent=input.value==='ai'?'待核对文字 / 检查主题':'待改文字（A）';a.placeholder=input.value==='ai'?'例如：隆重召开':'例如：再接再励';}
    if(b){b.labels[0].textContent=input.value==='ai'?'符合条件时的建议写法（B）':'建议写法（B，可留空）';b.placeholder=input.value==='ai'?'例如：召开；无法固定则留空':'例如：再接再厉';}
  };
  input.onchange = update; update();
}
function renderSearchKey() { $('web-separate-key').classList.toggle('hidden', $('web-reuse').checked); }
function jobCounterText(job) {
  const c = job.counters; if (!c) return '';
  if (job.collectorVersion === '2.2') return `<p class="meta">已检索 ${Number(c.searches)||0} 次 · 取得正文 ${Number(c.pages)||0} 篇（尝试 ${Number(c.fetchAttempts)||0}，失败 ${Number(c.failedPages)||0}） · 候选 ${Number(c.candidates)||0} 条<br>AI 整理 ${Number(c.aiCalls)||0} 次 · 引文或字段不合格 ${Number(c.rejected)||0} 条 · 重复跳过 ${Number(c.duplicates)||0} 条</p>`;
  return `<p class="meta">已检索 ${Number(c.searches) || 0} 次 · 取得正文 ${Number(c.pages) || 0} 篇${c.fetchAttempts ? '（尝试 ' + Number(c.fetchAttempts) + '，失败 ' + (Number(c.failedPages)||0) + '）' : ''} · 候选 ${Number(c.candidates) || 0} 条<br>AI 整理 ${Number(c.aiCalls) || 0} 次 · 依据或字段不合格 ${Number(c.rejected) || 0} 条 · 未成对照 ${Number(c.unpaired) || 0} 条 · 质量剔除 ${Number(c.qualityRejected)||0} 条 · 重复跳过 ${Number(c.duplicates) || 0} 条</p>`;
}
function showWorkbenchError(message) {
  $('workbench-error').textContent = message + '；可切换到其他页面后重新进入规则工作台。'; $('workbench-error').classList.remove('hidden');
}
function setWorkbenchTab(tab) {
  workbenchTab = tab;
  for (const el of document.querySelectorAll('[data-workbench-tab]')) { const active = el.dataset.workbenchTab === tab; el.classList.toggle('active', active); el.setAttribute('aria-selected', String(active)); }
  for (const name of ['collect', 'documents', 'candidates', 'maintenance']) $('workbench-' + name).classList.toggle('hidden', name !== tab);
  window.scrollTo({ top: 0, behavior: 'instant' });
}
function setActor(actor) {
  const previous = maintenance.actor;
  maintenance.actor = actor || '';
  for (const id of ['collection-actor', 'maintenance-actor']) if (!$(id).value.trim() || $(id).value === previous) $(id).value = maintenance.actor;
}
async function saveActor(value) {
  const actor = value.trim(); if (!actor) throw new Error('请填写维护者姓名');
  await api('/api/maintenance/profile', { actor }); setActor(actor); return actor;
}
async function loadWorkbench() {
  clearTimeout(workbenchTimer); const seq = ++workbenchSeq;
  const [snapshot, log] = await Promise.all([api('/api/workbench'), api('/api/maintenance')]);
  if (seq !== workbenchSeq || page !== 'workbench') return;
  workbench = snapshot; maintenance.logs = log.logs || []; if (log.actor) setActor(log.actor);
  $('workbench-error').classList.add('hidden'); renderWorkbench();
  if (workbench.busyJobId || (workbench.jobs || []).some(isJobRunning)) workbenchTimer = setTimeout(() => { if (page === 'workbench') loadWorkbench().catch(e => showWorkbenchError(e.message)); }, 1500);
}
function jobProgressHTML(current) {
  if (!current) return empty('等待你的任务', '从搜集规则输入主题，或从资料库发起全文整理。', '⌕');
  const running = isJobRunning(current);
  return `<div class="job-heading"><span class="pill ${running ? 'pending' : ['complete', 'completed', 'done'].includes(current.status) ? 'approved' : ''}">${esc(jobLabels[current.status] || current.status)}</span><span class="meta">${running ? '本次实时运行' : '已保存的历史结果'}</span></div><h3 class="job-topic">${esc(current.topic)}</h3><p class="meta">${esc(current.actor || '')} · ${esc(dateText(current.started || current.created))}</p>${current.goal ? `<div class="task-goal"><strong>AI对任务的理解</strong><p>${esc(current.goal)}</p></div>` : ''}${current.mode==='document'?documentProgressHTML(current):jobCounterText(current)}<p class="job-message">${esc(current.message || (running ? '正在处理，请稍候…' : '查看搜集记录了解本次运行。'))}</p>${(current.warnings || []).map(w => `<p class="hint warning-text">${esc(w)}</p>`).join('')}<div class="actions">${current.mode==='document'?documentJobButtons(current):''}${running && current.mode!=='document' ? `<button class="text-button danger" data-action="cancel-collection" data-id="${esc(current.id)}">取消本次搜集</button>` : `<button class="text-button" data-action="show-job-candidates" data-id="${esc(current.id)}">查看本次候选 →</button>`}<button class="text-button" data-action="view-job" data-id="${esc(current.id)}">运行详情</button></div>`;
}
function jobHistoryHTML(jobs, candidates) { return jobs.length ? jobs.map(j => `<article class="job-row"><div><strong>${esc(j.topic)}</strong><div class="meta">${esc(dateText(j.started || j.created))} · ${esc(j.actor || '维护者未填写')} · ${isJobRunning(j) ? '实时运行' : '历史记录'}</div></div><span class="pill ${isJobRunning(j) ? 'pending' : ''}">${esc(jobLabels[j.status] || j.status)}</span><div class="actions"><button class="text-button" data-action="focus-job" data-id="${esc(j.id)}">查看进度</button><button class="text-button" data-action="view-job" data-id="${esc(j.id)}">详情</button><button class="text-button" data-action="show-job-candidates" data-id="${esc(j.id)}">候选规则</button>${!isJobRunning(j) && !candidates.some(c => c.jobId === j.id && c.status === 'pending') ? `<button class="text-button danger" data-action="archive-job" data-id="${esc(j.id)}">清理记录</button>` : ''}</div></article>`).join('') : '<p class="hint">还没有搜集记录。</p>'; }
function renderWorkbench() {
  const jobs = workbench.jobs || [], candidates = workbench.candidates || [], pending = candidates.filter(c => c.status === 'pending').length;
  $('workbench-badge').textContent = pending || ''; $('candidate-count').textContent = pending ? String(pending) : '';
  const searchReady = model.ai.web?.hasKey || (model.ai.web?.reuseChatKey !== false && model.ai.hasKey);
  $('collection-config').innerHTML = model.ai.hasKey ? `AI：${esc(model.ai.model)} · ${searchReady ? '全网搜索已配置，也可只处理提供的材料。' : '可分析提供的材料；联网搜集前请在设置中保存搜索密钥。'}` : 'AI 密钥尚未配置。<button class="text-button" type="button" data-page="settings">前往设置</button>，保存后即可使用。';
  $('collection-start').disabled = !!workbench.busyJobId || jobs.some(isJobRunning);
  const current = ReviewViewState.currentJob(jobs, workbench.busyJobId, workbenchFocus, 'collection');
  $('collection-progress').innerHTML = jobProgressHTML(current);
  $('document-progress').innerHTML = jobProgressHTML(ReviewViewState.currentJob(jobs, workbench.busyJobId, documentFocus, 'document'));
  const busyDocument = jobs.find(j => j.id === workbench.busyJobId && j.mode === 'document');
  $('collection-availability').classList.toggle('hidden', !busyDocument);
  $('collection-availability').innerHTML = busyDocument ? '全文整理正在运行。你可以先填写主题；暂停全文任务后再发起新的搜集。<button type="button" class="text-button" data-workbench-tab="documents">查看全文进度</button>' : '';
  $('collection-jobs').innerHTML = jobHistoryHTML(jobs.filter(j => j.mode !== 'document'), candidates);
  $('document-jobs').innerHTML = jobHistoryHTML(jobs.filter(j => j.mode === 'document'), candidates);
  const priorJob = $('candidate-job').value;
  $('candidate-job').innerHTML = '<option value="all">全部搜集记录</option>' + jobs.map(j => `<option value="${esc(j.id)}">${esc(j.topic)} · ${esc(dateText(j.started || j.created))}</option>`).join('');
  $('candidate-job').value = jobs.some(j => j.id === priorJob) ? priorJob : 'all';
  renderCandidates(); renderMaintenance();
}
function renderCandidates() {
  const filter = $('candidate-filter').value, job = $('candidate-job').value;
  const fullJob=(workbench.jobs||[]).find(j=>j.id===job&&j.mode==='document');
  $('candidate-source-header').innerHTML=fullJob?`<section class="panel shared-source"><span class="eyebrow">同一份本机资料</span><h2>${esc(fullJob.sources[0].title)}</h2>${link(fullJob.sources[0].url)}<p class="hint">以下候选均来自这份资料。每条可单独展开依据；原文已保存在资料库。</p><button class="text-button" data-action="edit-document" data-id="${esc(fullJob.documentId)}">查看本机原文</button></section>`:'';
  $('refine-candidates').disabled=!!workbench.busyJobId||job==='all'||!(workbench.candidates||[]).some(c=>c.jobId===job&&c.status==='pending'&&c.kind==='ai'&&!hasWordPair(c));
  const candidates = (workbench.candidates || []).filter(c => (filter === 'all' || c.status === filter) && (job === 'all' || c.jobId === job));
  $('candidate-list').innerHTML = candidates.length ? candidates.map(c => c.status==='refined'?`<details class="panel refined-record"><summary>整理前：${esc(c.find)} · 已提炼为${c.refinedTo?.length||0}条对照</summary><p>${esc(c.reason)}</p>${candidateSources(c)}<button class="text-button" data-action="show-job-candidates" data-id="${esc(c.refinedJobId)}">查看提炼后的候选 →</button></details>`:`<article class="panel candidate-card"><div class="card-top">${c.status==='pending'?`<label class="check candidate-select"><input type="checkbox" data-candidate-select="${esc(c.id)}" ${selectedCandidates.has(c.id)?'checked':''}>选择此条</label>`:''}<span class="pill ${c.kind === 'ai' ? 'semantic' : ''}">${c.kind === 'ai' ? '需 AI 判断语境' : '可离线检查'}</span><span class="pill ${c.status === 'approved' ? 'approved' : c.status === 'pending' ? 'pending' : ''}">${esc(candidateLabels[c.status] || c.status)}</span></div>${c.status === 'pending' && c.reopenedReason ? `<div class="notice">${esc(c.reopenedReason)} 原审批记录可在维护记录中查看。</div>` : ''}${ruleExpression(c)}<div class="rule-explanation"><strong>检查要点</strong><p>${esc(c.reason || '')}</p></div><div class="scope-box"><strong>${c.kind==='ai'?'适用条件与例外 · 先看这里':'匹配范围'}</strong><p>${esc(c.scope || '尚未填写，审核时请补充。')}</p></div>${fullJob?`<details class="candidate-local-evidence"><summary>展开本条依据原文</summary>${(c.citations||[c]).map(q=>`<blockquote>${esc(q.evidence)}</blockquote>`).join('')}</details>`:candidateSources(c)}${c.status === 'pending' ? `<div class="actions candidate-actions"><button class="primary" data-action="approve-candidate" data-id="${esc(c.id)}">核对并决定入库</button><button class="text-button danger" data-action="reject-candidate" data-id="${esc(c.id)}">不收录</button>${!hasWordPair(c)?`<button class="text-button" data-action="refine-candidate" data-id="${esc(c.id)}" data-job-id="${esc(c.jobId)}">AI 提炼词语对照</button>`:''}</div>` : `<p class="meta">${esc(c.reviewer || c.actor || '')}${c.ruleId ? ' · 规则 ' + esc(c.ruleId) : ''}${c.note || c.decisionNote ? ' · ' + esc(c.note || c.decisionNote) : ''}${c.updated ? ' · ' + esc(dateText(c.updated)) : ''}</p>`}</article>`).join('') : empty('没有符合筛选条件的候选', filter === 'pending' ? '完成一次联网搜集后，符合条件的结果会在这里等待人工审核。' : '可切换候选状态或搜集记录。');
  const visible=new Set(candidates.filter(c=>c.status==='pending').map(c=>c.id));selectedCandidates=new Set([...selectedCandidates].filter(id=>visible.has(id)));updateBatchSelection();
}
function refineCandidates(jobId,candidateId) {
  const cs=(workbench.candidates||[]).filter(c=>c.jobId===jobId&&c.status==='pending'&&c.kind==='ai'&&!hasWordPair(c)&&(!candidateId||c.id===candidateId));
  if(!cs.length||jobId==='all')throw new Error('请先选择一条包含待审候选的搜集记录');
  dialog('提炼为词语对照',`<p>将${cs.length}条待审候选交给AI，拆成更清楚的“待改文字 → 建议写法”，保留适用条件和依据。</p><p class="hint">只使用已有原文，不重新搜索网页。会调用已配置AI，可能产生费用。成功提炼的原候选保留为整理前记录；无法提炼或失败的候选保持原样。新对照仍需人工批准。</p><label>维护者姓名</label><input name="actor" value="${esc(maintenance.actor)}" maxlength="60" required>`,async form=>{const actor=await saveActor(form.get('actor'));const next = await api('/api/workbench/refine',{jobId,candidateId,actor});workbenchFocus = next.id;setWorkbenchTab('collect');await loadWorkbench();toast('正在提炼，完成后查看本次候选');},'交给 AI 提炼');
}
function renderMaintenance() {
  const actionLabels = { 'candidate.approved': '批准候选规则', 'candidate.rejected': '驳回候选规则', 'collection.start': '发起规则搜集', 'collection.cancel': '取消规则搜集', 'rule.save': '保存规则', 'rule.delete': '删除规则', 'rule.toggle': '变更规则启停', 'document.save': '保存资料', 'document.delete': '删除资料', 'pack.import': '导入资料包', note: '维护说明' };
  $('maintenance-list').innerHTML = maintenance.logs.length ? maintenance.logs.map(log => {
    const after = log.after || {}, before = log.before || {}, describe = value => value?.title || value?.find || value?.topic || value?.status || '';
    return `<article class="panel maintenance-entry"><div class="log-heading"><strong>${esc(actionLabels[log.action] || log.action || '维护记录')}</strong><span class="meta">${esc(log.actor || '未署名')} · ${esc(dateText(log.time))}</span></div>${log.imported ? `<p class="meta">外来维护记录 · 原记录时间：${esc(dateText(log.originalTime) || log.originalTime || '未提供')} · 上方时间为本机导入时间</p>` : ''}${log.note ? `<p>${esc(log.note)}</p>` : ''}${log.sourceUrl ? link(log.sourceUrl, '关联来源 ↗') : ''}${describe(before) || describe(after) ? `<details><summary>查看变更摘要</summary>${describe(before) ? `<p class="meta">变更前：${esc(describe(before))}</p>` : ''}${describe(after) ? `<p class="meta">变更后：${esc(describe(after))}</p>` : ''}${before.kind && before.kind !== after.kind ? `<p class="meta">执行方式：${esc(before.kind)} → ${esc(after.kind || '')}</p>` : ''}</details>` : ''}</article>`;
  }).join('') : empty('还没有维护记录', '搜集、审核和规则变更会在这里留痕，也可以填写维护说明。');
}
function decideCandidate(id, decision) {
  const c = workbench.candidates.find(item => item.id === id); if (!c || c.status !== 'pending') throw new Error('这条候选已处理，请刷新后查看');
  const approving = decision === 'approved';
  const body = `${candidateSources(c)}${approving ? `${ruleKindField(c.kind || 'ai')}<div class="modal-form-row"><div><label>待查文字 / 规则简称</label><input name="find" value="${esc(c.find)}" maxlength="120" required></div><div><label>建议文字（可留空）</label><input name="replacement" value="${esc(c.replacement || '')}" maxlength="200"></div></div><label>适用条件与例外</label><textarea name="scope" maxlength="1000">${esc(c.scope || '')}</textarea><label>问题说明</label><textarea name="reason" maxlength="1000">${esc(c.reason || '')}</textarea><label>分类</label><input name="category" value="${esc(c.category || '联网搜集')}" maxlength="40">` : `<p>驳回候选：${esc(c.find)}</p><p class="hint">驳回后保留候选和审核记录，不加入生效规则库。</p>`}<label>审核人姓名</label><input name="actor" value="${esc(maintenance.actor || '')}" maxlength="60" required><label>审核意见${approving ? '（可选）' : '（必填）'}</label><textarea name="note" maxlength="1000" ${approving ? '' : 'required'} placeholder="填写核对结果或不收录的原因"></textarea>${approving ? '<div class="notice">确认后将保存该规则和对应原文资料，并按所选方式启用。请先打开出处，核对原始发布单位、原文、现行版本及适用范围。规则由AI加工设计；以上原文用于核对依据，所有引用资料会随规则一起入库。</div>' : ''}`;
  dialog(approving ? '审核候选规则' : '驳回候选规则', body, async form => {
    const values = Object.fromEntries(form); if (approving && values.kind === 'ai' && !values.scope.trim()) throw new Error('请填写适用条件');
    const actor = await saveActor(values.actor);
    await api('/api/workbench/decide', { id: c.id, expectedUpdated:c.updated, decision, actor, note: values.note, ...(approving ? { rule: { find: values.find, replacement: values.replacement || null, kind: values.kind, scope: values.scope, reason: values.reason, category: values.category } } : {}) });
    await refresh(true); toast(approving ? '已人工批准入库，可在规则库查看' : '已驳回，审核意见已留存');
  }, approving ? '人工确认，批准入库' : '确认驳回');
  if (approving) { bindRuleKind(); if (c.kind === 'ai') { $('rule-kind').querySelector('option[value="literal"]').disabled = true; $('rule-kind-note').textContent += ' 此候选涉及语境，不能在这里改成无条件字面规则。'; } }
}
function download(name, contents, type) { const url = URL.createObjectURL(new Blob([contents], { type })), a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
async function parseSelectedFile(file) {
  if (file.size > 12 * 1024 * 1024) throw new Error('文件最大12MB');
  const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result.split(',')[1]); reader.onerror = reject; reader.readAsDataURL(file); });
  return api('/api/file/parse', { name: file.name, data });
}
async function prepareAI() {
  if (!model.ai.hasKey) { navigate('settings'); toast('请先填写并保存联网 AI 接口配置'); return; }
  const draft = fullText();
  const result = await busy($('prepare-ai'), () => api('/api/context', { text: draft }), '正在匹配资料…');
  if (!result.references.length) throw new Error('未找到相关的已收录资料，请先在资料库确认收录或补充文件');
  work.references = result.references; resultTab = 'references'; renderResults();
  dialog('确认发送给联网 AI', `<p>接口：${esc(model.ai.baseURL)}<br>模型：${esc(model.ai.model)}</p><div class="notice">本次将发送当前稿件全文（${draft.length.toLocaleString()} 字）、${result.references.length} 段已收录资料及 ${(result.rules || []).length} 条已审定的 AI 语境规则。可能产生 API 费用。</div>${(result.rules || []).length ? `<details class="context-rules"><summary>查看本次 AI 语境规则及适用条件</summary>${result.rules.map(r => `<p><strong>${esc(r.find)}</strong><br>${esc(r.scope)}</p>`).join('')}</details>` : ''}<p class="hint">可取消后先在右侧“引用资料”查看片段。资料检索不保证覆盖全部相关条款；AI 建议仍需人工判断。</p>`, async () => {
    if (fullText() !== draft) throw new Error('稿件已改动，请取消后重新准备 AI 审校');
    $('draft').disabled = true; $('draft-title').disabled = true;
    try {
      const data = await api('/api/ai/review', { text: draft });
      if (fullText() !== draft) { toast('稿件已变化，本次 AI 结果未应用，请重新检查'); return; }
      const offline = await api('/api/scan', { text: draft });
      work.findings = [...offline.findings, ...data.findings].sort((a, b) => (a.start ?? 999999) - (b.start ?? 999999));
      work.decisions = {}; work.references = data.references; work.checked = true;
      work.aiNote = `AI：${data.model}。${data.summary || '请逐项核对建议。'}${data.rejected ? `已过滤${data.rejected}项无法定位原文或引文的建议。` : ''}${data.usage?.total_tokens ? `本次用量：${data.usage.total_tokens} tokens。` : ''}${data.note}`;
      resultTab = 'findings'; renderResults(); toast('AI 结果已返回，请逐项核对');
    } finally { $('draft').disabled = false; $('draft-title').disabled = false; }
  }, '联网发送并审校');
}
function exportReport() {
  if (!work.checked) throw new Error('请先检查稿件再导出报告');
  const rows = work.findings.map(f => `<tr><td>${esc(f.original)}</td><td>${esc(f.replacement || '请人工核实')}</td><td>${esc(f.reason)}</td><td>${esc({ accepted: '已采纳', ignored: '已忽略', verified: '已核实' }[work.decisions[f.key]] || '待处理')}</td><td>${f.citations?.map(c => `${esc(c.title)}<blockquote>${esc(c.quote)}</blockquote>${link(c.url)}`).join('') || esc(f.source?.label || '') + ' ' + link(f.source?.url)}</td></tr>`).join('');
  const body = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'"><title>新闻稿审校报告</title><style>body{font:14px/1.8 'Microsoft YaHei',sans-serif;max-width:1100px;padding:40px;margin:auto;color:#302c2e}h1{font-size:25px}table{border-collapse:collapse;width:100%;font-size:12px}td,th{border:1px solid #ddd;padding:12px;text-align:left;vertical-align:top;overflow-wrap:anywhere}pre{white-space:pre-wrap;background:#faf7f2;padding:20px}blockquote{margin:8px 0;border-left:2px solid #aaa;padding:8px}a{color:#8b3948}</style><h1>应用经济学院团委宣传部审校工作台 · 审校报告</h1><p>${esc(new Date().toLocaleString('zh-CN'))}</p><p>本报告为初校记录，不代表审核通过。</p><h2>原稿</h2><pre>${esc(fullText())}</pre><h2>处理清单</h2><table><tr><th>原文</th><th>建议</th><th>说明</th><th>处理</th><th>依据</th></tr>${rows}</table><p>${esc(work.aiNote)}</p><h2>采纳后的预览</h2><pre>${esc(ReviewEngine.revised(fullText(), work.findings, work.decisions))}</pre></html>`;
  download('新闻稿审校报告.html', body, 'text/html;charset=utf-8');
}
const actions = {
  'document-fulltext': async el => startFullDocument(el.dataset.id),
  'pause-document': async el => {await api('/api/workbench/pause',{id:el.dataset.id});await loadWorkbench();toast('已暂停，进度已保存');},
  'resume-document': async el => {const actor=await saveActor(maintenance.actor||model.actor);await api('/api/workbench/resume',{id:el.dataset.id,actor});documentFocus=el.dataset.id;setWorkbenchTab('documents');await loadWorkbench();toast('正在继续未完成的段落');},
  'refine-candidate': async el => refineCandidates(el.dataset.jobId,el.dataset.id),
  'approve-candidate': async el => decideCandidate(el.dataset.id, 'approved'),
  'reject-candidate': async el => decideCandidate(el.dataset.id, 'rejected'),
  'focus-job': async el => { const j = workbench.jobs.find(j => j.id === el.dataset.id); if (!j) return; if (j.mode === 'document') documentFocus = j.id; else workbenchFocus = j.id; setWorkbenchTab(j.mode === 'document' ? 'documents' : 'collect'); renderWorkbench(); },
  'show-job-candidates': async el => { $('candidate-job').value = el.dataset.id; $('candidate-filter').value = workbench.candidates.some(c=>c.jobId===el.dataset.id&&c.status==='pending')?'pending':'all'; setWorkbenchTab('candidates'); renderCandidates(); },
  'cancel-collection': async el => confirmAction('取消本次搜集', '已完成的候选和运行记录会保留，系统将停止后续请求。', async () => { await api('/api/workbench/cancel', { id: el.dataset.id }); await loadWorkbench(); toast('已请求取消本次搜集'); }, '取消本次搜集'),
  'archive-job': async el => dialog('清理已处理的搜集记录', `<p>将删除这次搜集的运行详情和已处理候选。已入库的资料、规则以及维护日志会保留。</p><label>维护者姓名</label><input name="actor" maxlength="60" value="${esc(maintenance.actor)}" required><label>清理说明（可选）</label><textarea name="note" maxlength="1000"></textarea>`, async form => { const actor = await saveActor(form.get('actor')); await api('/api/workbench/archive', { id: el.dataset.id, actor, note: form.get('note') }); await loadWorkbench(); toast('已清理，入库资料与规则保留'); }, '确认清理记录'),
  'view-job': async el => {
    const job = await api('/api/workbench/job?id=' + encodeURIComponent(el.dataset.id));
    const sources = job.sources || [], steps = job.steps || [];
    dialog(job.mode === 'document' ? '全文整理运行详情' : '搜集运行详情', `<span class="pill">${esc(jobLabels[job.status] || job.status)}</span><h3>${esc(job.topic)}</h3><p class="meta">${esc(job.actor || '')} · ${esc(dateText(job.started || job.created))} · ${isJobRunning(job) ? '实时运行状态' : '本机保存的历史记录'}</p><p>${esc(job.message || '')}</p>${(job.warnings || []).map(w => `<div class="notice">${esc(w)}</div>`).join('')}<details><summary>查看本次指令与AI搜集计划</summary><p>${esc(job.instruction || job.topic)}</p><p>${esc(job.goal || '')}</p>${(job.queries || []).map(q=>`<p class="meta">检索：${esc(q)}</p>`).join('')}${job.selectionNote ? `<p>${esc(job.selectionNote)}</p>` : ''}</details>${job.mode==='document'?documentProgressHTML(job):jobCounterText(job)}${job.mode==='document'?`<details><summary>逐段处理与跳过说明</summary>${(job.parts||[]).map((p,i)=>`<section class="part-record"><strong>第${i+1}段 · ${p.start+1}—${p.end}字 · ${p.status==='done'?'已处理':'待处理'}</strong><p>${esc(p.summary||'')}</p>${(p.skipped||[]).map(s=>`<blockquote>${esc(s.quote)}<p>未列为候选：${esc(s.reason)}</p></blockquote>`).join('')}</section>`).join('')}</details>`:''}<h3>处理过程</h3>${steps.length ? `<ol class="job-steps">${steps.map(s => `<li>${esc(typeof s === 'string' ? s : s.message || s.label || s.title || s.stage || '')}${typeof s === 'object' && (s.time || s.at) ? `<small>${esc(dateText(s.time || s.at))}</small>` : ''}</li>`).join('')}</ol>` : '<p class="hint">暂无分步记录。</p>'}${job.qualityChecks?.length ? `<details><summary>词语对照质量复核记录</summary>${job.qualityChecks.map(q=>`<p><strong>${esc(q.find)} → ${esc(q.replacement)}</strong> · ${q.keep?'通过':'已剔除'}<br>${esc(q.reason)}</p>`).join('')}</details>`:''}<h3>读取来源</h3>${sources.length ? sources.map(s => `<div class="job-source"><strong>${esc(s.title || s.url)}</strong> ${link(s.url)}<p class="meta">${esc(s.publisher || s.site || '来源待核对')}${s.published ? (job.instruction ? ' · 正文日期：' : ' · 日期线索（待核对）：') + esc(s.published) : ' · 日期待核对'}${s.version ? ' · 版本：' + esc(s.version) : ''}</p>${s.verification ? `<p class="hint">${esc(s.verification)}</p>` : ''}</div>`).join('') : '<p class="hint">本次尚无已读取的原文来源。</p>'}`, async () => {}, '关闭详情');
  },
  demo: async () => { $('draft-title').value = '固定表述测试，请勿发布'; $('draft').value = ReviewEngine.sample; invalidate(); toast('已填入两条固定表述的测试样文'); },
  decision: async el => { const key = el.dataset.key, value = el.dataset.decision; const next = { ...work.decisions, [key]: value }; ReviewEngine.revised(fullText(), work.findings, next); work.decisions = next; renderResults(); },
  locate: async el => { const f = work.findings.find(f => f.key === el.dataset.key), titleLen = $('draft-title').value.trim() ? $('draft-title').value.trim().length + 2 : 0; if (f.start < titleLen) { $('draft-title').focus(); $('draft-title').setSelectionRange(f.start, Math.min(f.end, titleLen - 2)); } else { $('draft').focus(); $('draft').setSelectionRange(f.start - titleLen, f.end - titleLen); } },
  'copy-preview': async () => { const s = ReviewEngine.revised(fullText(), work.findings, work.decisions); try { await navigator.clipboard.writeText(s); toast('预览文字已复制'); } catch { throw new Error('浏览器未允许复制，请手动选中预览文字复制'); } },
  'edit-document': async el => editDocument(await api('/api/document?id=' + encodeURIComponent(el.dataset.id))),
  'view-template': async el => viewTemplate(el.dataset.id),
  'use-template-review': async el => {
    const mode = el.dataset.mode || 'general';
    if (typeof window.setDirectReviewMode === 'function') window.setDirectReviewMode(mode);
    navigate('direct-review');
    toast(`已切换到「懒人一键审稿 · ${mode === 'college-doc' ? '公文全套' : '新闻稿全套'}」`);
  },
  'delete-document': async el => confirmAction('删除资料', '删除资料后，关联自定义规则将退回待审，原有审校记录会保留。', async () => { await api('/api/document/delete', { id: el.dataset.id }); await refresh(true); toast('资料已删除'); }),
  'edit-rule': async el => editRule(model.rules.find(r => r.id === el.dataset.id)),
  'extract-rules': async el => { const d = await api('/api/document?id=' + encodeURIComponent(el.dataset.id)); dialog('AI 整理候选规则', `<p>${esc(d.title)}</p><div class="notice">将向所配置的 AI 接口发送下方段落，可能产生费用。只整理可字面检查的候选对照，返回后不会自动启用。</div><label>本次整理段落（最多18,000字，必须是正文连续原文）</label><textarea name="section" class="document-text" maxlength="18000" required>${esc(d.text.slice(0, 18000))}</textarea>${d.text.length > 18000 ? '<p class="hint">资料较长，当前仅放入前18,000字。可从资料正文另选连续段落，分批整理。</p>' : ''}`, async form => { const r = await api('/api/ai/extract', { id: d.id, section: form.get('section') }); await refresh(true); navigate('rules'); $('rule-filter').value = 'pending'; renderRules(); toast(`已新增${r.created}条待审候选${r.rejected ? `，过滤${r.rejected}条无有效原文对照的结果` : ''}`); }, '联网整理候选规则'); },
  'open-review': async el => { const r = await api('/api/review?id=' + encodeURIComponent(el.dataset.id)); $('draft-title').value = ''; $('draft').value = r.text; Object.assign(work, { findings: r.findings, decisions: r.decisions, checked: true, aiNote: r.aiNote || '', recordId: r.id, references: r.findings.flatMap(f => f.citations || []).map(c => ({ ...c, text: c.quote })) }); resultTab = 'findings'; renderResults(); navigate('review'); $('char-count').textContent = `${r.text.length.toLocaleString()} / 50,000 字`; toast('已载入保存时的审校记录；重新检查可使用当前规则'); },
  'delete-review': async el => confirmAction('删除审校记录', '该记录的稿件和处理结果会从本机记录中删除。资料与规则不受影响。', async () => { await api('/api/review/delete', { id: el.dataset.id }); await refresh(); toast('记录已删除'); })
};
document.addEventListener('click', e => {
  const nav = e.target.closest('[data-page]'); if (nav) navigate(nav.dataset.page);
  const tab = e.target.closest('[data-result]'); if (tab) { resultTab = tab.dataset.result; renderResults(); }
  const workbenchButton = e.target.closest('[data-workbench-tab]'); if (workbenchButton) setWorkbenchTab(workbenchButton.dataset.workbenchTab);
  const action = e.target.closest('[data-action]'); if (action && actions[action.dataset.action]) actions[action.dataset.action](action).catch(e => toast(e.message));
  if (e.target.closest('.close-modal')) $('modal').close();
});
document.addEventListener('change', e => { const id = e.target.dataset.toggleRule; if (id) api('/api/rule/toggle', { id, disabled: !e.target.checked }).then(() => refresh(true)).catch(e => toast(e.message)); });
$('draft').addEventListener('input', invalidate); $('draft-title').addEventListener('input', invalidate);
$('scan').onclick = () => busy($('scan'), async () => { const draft = fullText(), r = await api('/api/scan', { text: draft }); if (fullText() !== draft) throw new Error('稿件已改动，请重新检查'); work.findings = r.findings; work.decisions = {}; work.checked = true; work.aiNote = ''; work.references = []; resultTab = 'findings'; renderResults(); }, '正在检查…').catch(e => toast(e.message));
$('prepare-ai').onclick = () => prepareAI().catch(e => toast(e.message));
if ($('send-to-direct')) $('send-to-direct').onclick = () => {
  const content = fullText().trim();
  if (!content) { toast('请先放入稿件，再发送到懒人一键审稿'); $('draft').focus(); return; }
  if (typeof window.loadDraftIntoDirectReview === 'function') window.loadDraftIntoDirectReview(content);
  navigate('direct-review');
  toast('已带入当前稿件，在上方勾选节点后点击开始即可');
};
$('source-webpage').onclick = openWebpageImport;
$('candidate-batch-approve').onclick=()=>batchCandidates('approved');$('candidate-batch-reject').onclick=()=>batchCandidates('rejected');
$('candidate-select-all').onchange=e=>{selectedCandidates=new Set(e.target.checked?[...document.querySelectorAll('[data-candidate-select]')].slice(0,100).map(x=>x.dataset.candidateSelect):[]);renderCandidates();};
document.addEventListener('change',e=>{if(!e.target.matches('[data-candidate-select]'))return;const id=e.target.dataset.candidateSelect;if(e.target.checked&&selectedCandidates.size>=100){e.target.checked=false;toast('每次最多选择100条');return;}if(e.target.checked)selectedCandidates.add(id);else selectedCandidates.delete(id);updateBatchSelection();});
$('source-new').onclick = () => editDocument(); $('rule-new').onclick = () => editRule();
$('source-file').onclick = () => { fileMode = 'source'; $('file-input').click(); }; $('draft-import').onclick = () => { fileMode = 'draft'; $('file-input').click(); };
$('file-input').onchange = async e => { const file = e.target.files[0]; e.target.value = ''; if (!file) return; toast('正在本机提取文件文字…'); try { const parsed = await parseSelectedFile(file); if (fileMode === 'draft') { if (parsed.text.length > 50000) throw new Error('稿件超过50,000字上限'); $('draft-title').value = ''; $('draft').value = parsed.text; invalidate(); toast('稿件已导入'); } else editDocument(parsed); } catch (e) { toast(e.message); } };
$('rule-search').oninput = renderRules; $('rule-filter').onchange = renderRules;
$('library-search').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderLibrary, 220); }; $('library-filter').onchange = renderLibrary;
$('ai-settings').onsubmit = e => { e.preventDefault(); busy(e.submitter, async () => { await api('/api/ai/settings', { provider: 'deepseek', baseURL: $('ai-url').value, model: $('ai-model').value, apiKey: $('ai-key').value, clearKey: $('clear-key').checked, maxTokens: Number($('ai-tokens').value), jsonMode: true, web: { baseURL: $('web-url').value, apiKey: $('web-key').value, clearKey: $('web-clear-key').checked, reuseChatKey: $('web-reuse').checked } }); await refresh(); toast('AI 与搜索配置已保存'); }).catch(e => toast(e.message)); };
$('deepseek-preset').onclick = () => { $('ai-provider').value = 'deepseek'; $('ai-url').value = 'https://api.deepseek.com'; $('ai-model').value = 'deepseek-flash'; $('ai-tokens').value = '4000'; $('ai-json').checked = true; $('web-url').value = 'https://api.deepseek.com/v1/tools'; $('web-reuse').checked = true; renderSearchKey(); toast('已填入 DeepSeek 预设，请填写自己的密钥并保存配置'); };
$('web-reuse').onchange = renderSearchKey;
$('test-ai').onclick = () => busy($('test-ai'), async () => { const r = await api('/api/ai/test', {}); toast(r.ok ? '接口测试成功：' + r.model : '接口已返回，但未按要求输出测试结果'); }, '正在联网测试…').catch(e => toast(e.message));
$('test-web').onclick = () => dialog('测试联网搜索', '<p>将使用已保存的搜索配置发起一次少量公开信息搜索，验证搜索接口能否返回结果。</p><div class="notice">这会调用联网搜索服务，可能产生费用。请先保存接口配置。</div>', async () => { const r = await api('/api/ai/web-test', {}), count = r.count ?? (Array.isArray(r.results) ? r.results.length : undefined); $('web-test-result').textContent = r.message || (r.ok ? `搜索接口测试成功${count !== undefined ? '，返回 ' + count + ' 条结果' : ''}。` : '搜索接口已返回，请核对配置。'); toast($('web-test-result').textContent); }, '联网测试搜索');
$('candidate-filter').onchange = renderCandidates; $('candidate-job').onchange = renderCandidates;
$('refine-candidates').onclick=()=>{try{refineCandidates($('candidate-job').value);}catch(e){toast(e.message);}};
$('collection-form').onsubmit = e => { e.preventDefault(); busy($('collection-start'), async () => {
  const instruction = $('collection-topic').value.trim();
  if (!model.ai.hasKey) throw new Error('请先到设置页配置并保存 AI 密钥');
  const actor = await saveActor($('collection-actor').value);
  const newJob = await api('/api/workbench/start', { instruction, maxPages: Number($('collection-pages').value), actor }); workbenchFocus = newJob.id;
  await loadWorkbench(); toast('搜集已开始，候选结果需逐条人工审核');
}, '正在发起搜集…').catch(e => toast(e.message)).finally(() => { $('collection-start').disabled = !!workbench.busyJobId || (workbench.jobs || []).some(isJobRunning); }); };
for (const button of document.querySelectorAll('[data-collection-example]')) button.onclick=()=>{ const input=$('collection-topic'); input.value=button.dataset.collectionExample; input.focus(); const marker='【粘贴网页地址】',at=input.value.indexOf(marker); if(at>=0)input.setSelectionRange(at,at+marker.length); };
$('maintenance-form').onsubmit = e => { e.preventDefault(); busy(e.submitter, async () => { const actor = await saveActor($('maintenance-actor').value); await api('/api/maintenance/note', { actor, note: $('maintenance-note').value }); $('maintenance-note').value = ''; await loadWorkbench(); toast('维护说明已保存'); }).catch(e => toast(e.message)); };
$('save-review').onclick = () => busy($('save-review'), async () => { if (!work.checked) throw new Error('请先检查稿件'); const r = await api('/api/review/save', { id: work.recordId, title: $('draft-title').value.trim() || fullText().split('\n')[0].slice(0, 100) || '未命名审校', text: fullText(), findings: work.findings, decisions: work.decisions, aiNote: work.aiNote }); work.recordId = r.id; await refresh(); toast('稿件和审校结果已保存到本机记录'); }).catch(e => toast(e.message));
$('export-report').onclick = () => { try { exportReport(); } catch (e) { toast(e.message); } };
$('pack-export').onclick = () => api('/api/pack/export').then(pack => { download('宣传部资料更新包_' + new Date().toISOString().slice(0, 10) + '.reviewpack.json', JSON.stringify(pack, null, 2), 'application/json;charset=utf-8'); toast('已生成资料包，浏览器将开始下载'); }).catch(e => toast(e.message));
$('pack-import').onclick = () => $('pack-input').click();
$('pack-input').onchange = async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  try {
    if (file.size > 25 * 1024 * 1024) throw new Error('资料包最大25MB');
    let pack = JSON.parse(await file.text());
    if (!pack.format && Array.isArray(pack.rules) && pack.rules.length <= 200) {
      pack = { format: 'campus-review-library', version: 1, documents: [], disabled: [], rules: pack.rules.map(r => ({ id: 'C_' + (crypto.randomUUID()), find: r.find, replacement: r.replacement ?? null, reason: r.reason || '从旧版HTML导入，请重新审定。', scope: r.scope || '旧版自定义规则', category: r.category || '旧版导入', status: 'pending' })) };
    }
    const p = await api('/api/pack/preview', pack);
    dialog('资料包导入预览', `<p>新增资料：<strong>${p.documents}</strong> 份；更新资料：<strong>${p.updatedDocuments}</strong> 份<br>新增规则：<strong>${p.rules}</strong> 条；更新规则：<strong>${p.updatedRules}</strong> 条<br>内容相同，跳过：<strong>${p.skipped}</strong> 项</p><div class="notice">将按资料包更新同编号的变更内容；新增和更新内容统一进入待审。更新前自动备份原资料包，不会覆盖稿件、记录、API配置或规则启停状态。</div>`, async () => { await api('/api/pack/import', pack); await refresh(true); toast('已导入，请在资料库和规则库审定新增及更新内容'); }, '确认导入 / 更新并加入待审');
  } catch (e) { toast(e.message); }
};
$('quit').onclick = () => confirmAction('退出软件', '未保存记录的稿件将在退出后丢失。资料和规则已经直接保存。', async () => { clearTimeout(workbenchTimer); workbenchSeq++; await api('/api/shutdown', {}); $('modal').close(); document.body.innerHTML = '<main class="shutdown"><div class="content"><h1>软件已退出</h1><p>可以关闭这个标签页。下次双击启动器即可继续使用。</p></div></main>'; }, '退出软件');
if ($('cloud-logout')) $('cloud-logout').onclick = async () => {
  try { await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }); } catch {}
  model = null; clearTimeout(workbenchTimer); workbenchSeq++;
  if ($('modal')?.open) $('modal').close();
  $('draft-title').value = ''; $('draft').value = ''; invalidate();
  if (typeof window.clearDirectReviewDraft === 'function') window.clearDirectReviewDraft();
  showCloudLogin('已退出当前身份并清空页面草稿，可重新输入口令登录。');
};
if ($('cloud-login-form')) $('cloud-login-form').onsubmit = async e => {
  e.preventDefault();
  const btn = $('cloud-login-submit'), code = $('cloud-passcode').value.trim();
  if (!code) { $('cloud-login-error').textContent = '请输入访问口令'; return; }
  $('cloud-login-error').textContent = '';
  btn.disabled = true; btn.textContent = '正在验证…';
  try {
    const r = await fetch('/api/auth/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passcode: code }) });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || '口令验证失败');
    await refresh(); renderResults();
    toast(`已进入${data.role === 'admin' ? '管理员模式' : '部员模式'}`);
  } catch (err) { $('cloud-login-error').textContent = err.message; }
  finally { btn.disabled = false; btn.textContent = '验证并进入工作台 →'; }
};
window.addEventListener('pagehide', () => { clearTimeout(workbenchTimer); workbenchSeq++; });
refresh().then(renderResults).catch(e => { if (e.authRequired) return; $('result-body').innerHTML = empty('软件未能连接', e.message); toast(e.message); });
