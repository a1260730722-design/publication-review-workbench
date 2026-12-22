'use strict';
(() => {
  const draft = $('direct-draft'), form = $('direct-form'), send = $('direct-send'), stopBtn = $('direct-stop');
  const importer = $('direct-import'), demoBtn = $('direct-demo'), fileInput = $('direct-file'), webImportBtn = $('direct-web-import');
  const flowEl = $('wf-flow'), summaryEl = $('wf-selected-summary'), resultTabsEl = $('wf-result-tabs');
  const modeBar = $('direct-mode-bar'), modeDesc = $('direct-mode-desc'), promptBox = $('direct-prompt-box');
  const promptInput = $('direct-prompt-input'), promptSave = $('direct-prompt-save'), promptReset = $('direct-prompt-reset'), promptBadge = $('direct-prompt-badge'), promptState = $('direct-prompt-state');
  const copyCurrentBtn = $('direct-copy-current'), copyAllBtn = $('direct-copy'), exportBtn = $('direct-export');

  const NODES = [
    { id: 'offline', num: '01', name: '离线规则初校', tag: '本地脚本', tagType: 'local', needsAI: false, hasPrompt: false },
    { id: 'context', num: '02', name: '语境规则核查', tag: 'AI 语义', tagType: 'ai', needsAI: true, hasPrompt: false },
    { id: 'fluency', num: '03', name: '语句通顺与润色', tag: 'AI 润色', tagType: 'ai', needsAI: true, hasPrompt: true },
    { id: 'general', num: '04', name: '政治风险与表述规范', tag: 'AI 规范', tagType: 'ai', needsAI: true, hasPrompt: true },
    { id: 'college-news', num: '05', name: '本院新闻稿规范', tag: 'AI 模板', tagType: 'ai', needsAI: true, hasPrompt: true },
    { id: 'college-doc', num: '06', name: '本院公文规范', tag: 'AI 模板', tagType: 'ai', needsAI: true, hasPrompt: true }
  ];

  const PRESETS = {
    news: ['offline', 'context', 'fluency', 'general', 'college-news'],
    general: ['offline', 'fluency', 'general'],
    doc: ['offline', 'context', 'fluency', 'general', 'college-doc'],
    all: ['offline', 'context', 'fluency', 'general', 'college-news', 'college-doc']
  };

  const FALLBACK_MODES = {
    fluency: { id: 'fluency', label: '语句通顺与润色', shortDesc: '逐句排查语病、拗口长句与重复啰嗦，给出可直接替换的改写（支持自定义提示词）', defaultPrompt: '', prompt: '', customized: false },
    general: { id: 'general', label: '政治风险与表述规范', shortDesc: '严查政治风险红线、党政口径与表述规范（支持自定义提示词）', defaultPrompt: '', prompt: '', customized: false },
    'college-news': { id: 'college-news', label: '本院新闻稿规范', shortDesc: '按本院新闻稿规范分主次报告（支持自定义提示词）', defaultPrompt: '', prompt: '', customized: false },
    'college-doc': { id: 'college-doc', label: '本院公文规范', shortDesc: '按本院非红头公文规范分主次报告（支持自定义提示词）', defaultPrompt: '', prompt: '', customized: false }
  };

  let enabled = new Set(PRESETS.news);
  let nodeRuns = {}; // { [id]: { status: 'idle'|'running'|'done'|'error'|'stopped', findings?, reply?, skipped?, ruleCount?, model?, usage?, truncated?, ms?, error?, saved? } }
  let activeTab = 'offline'; // node id or 'all'
  let promptMode = 'college-news';
  let lastDraft = '';
  let running = false, stopRequested = false, importing = false, savingPrompt = false;
  let runningNodeId = '', runningStartedAt = 0, runClockTimer = null;
  const editedPrompts = {};

  function modeInfo(id) {
    const list = model?.directReviewModes;
    if (Array.isArray(list)) {
      const hit = list.find(m => m.id === id);
      if (hit) return hit;
    }
    return FALLBACK_MODES[id] || FALLBACK_MODES.general;
  }

  function promptTextFor(id) {
    const info = modeInfo(id);
    return Object.prototype.hasOwnProperty.call(editedPrompts, id) ? editedPrompts[id] : (info.prompt || info.defaultPrompt || '');
  }

  function error(message = '') {
    $('direct-error').textContent = message;
    $('direct-error').classList.toggle('hidden', !message);
  }

  function activePresetKey() {
    for (const [k, list] of Object.entries(PRESETS)) {
      if (list.length === enabled.size && list.every(id => enabled.has(id))) return k;
    }
    return '';
  }

  function anyDone() {
    return NODES.some(n => nodeRuns[n.id]?.status === 'done');
  }

  function nodeBadgeText(n) {
    const r = nodeRuns[n.id];
    if (!enabled.has(n.id) && !r) return '未启用';
    if (!r || r.status === 'idle') return enabled.has(n.id) ? '待命' : '未启用';
    if (r.status === 'running') return '审校中…';
    if (r.status === 'stopped') return '已停止';
    if (r.status === 'error') return '执行失败';
    if (n.id === 'offline') return r.findings?.length ? `命中 ${r.findings.length} 处` : '0 处问题';
    if (n.id === 'context' && r.skipped) return '0 条规则';
    const len = (r.reply || '').length;
    return len ? `已完成 · ${len.toLocaleString()} 字` : '已完成';
  }

  function formatOfflinePlain(findings) {
    if (!findings?.length) return '未发现命中离线规则的字词或标点问题。';
    return findings.map((f, idx) => {
      const change = f.replacement !== null ? `「${f.original}」 → 「${f.replacement}」` : `「${f.original}」（需人工核实）`;
      return `${idx + 1}. [第${f.line || '?'}行 · ${f.category || '离线规则'}] ${change}\n   说明：${f.reason || '请核对规范写法。'}`;
    }).join('\n');
  }

  function plainTextForNode(n) {
    const r = nodeRuns[n.id];
    if (!r || r.status !== 'done') return '';
    if (n.id === 'offline') return `【${n.num} ${n.name}】\n${formatOfflinePlain(r.findings)}`;
    return `【${n.num} ${n.name}】\n${r.reply || ''}`;
  }

  function buildCombinedPlain() {
    const blocks = NODES.map(plainTextForNode).filter(Boolean);
    if (!blocks.length) return '';
    return `应用经济学院团委宣传部审校工作台 · 懒人一键审稿报告\n生成时间：${new Date().toLocaleString('zh-CN')}\n\n${blocks.join('\n\n' + '─'.repeat(36) + '\n\n')}`;
  }

  function buildCombinedMarkdown() {
    const blocks = NODES.map(n => {
      const r = nodeRuns[n.id];
      if (!r || r.status !== 'done') return '';
      if (n.id === 'offline') return `## ${n.num} ${n.name}\n\n${formatOfflinePlain(r.findings)}`;
      return `## ${n.num} ${n.name}\n\n${r.reply || ''}`;
    }).filter(Boolean);
    if (!blocks.length) return '';
    return `# 审校工作台 · 懒人一键审稿报告\n\n> 生成时间：${new Date().toLocaleString('zh-CN')}  \n> 说明：本报告由各独立审校节点分别产出，最终发布仍须人工复核。\n\n${blocks.join('\n\n---\n\n')}\n`;
  }

  function renderFlow() {
    if (!flowEl) return;
    const count = enabled.size;
    if (summaryEl) summaryEl.textContent = `已启用 ${count} / ${NODES.length} 个节点`;
    const curPreset = activePresetKey();
    document.querySelectorAll('[data-wf-preset]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.wfPreset === curPreset);
      btn.disabled = running || importing;
    });

    const parts = [];
    NODES.forEach((n, idx) => {
      const isOn = enabled.has(n.id);
      const r = nodeRuns[n.id];
      const st = r?.status || 'idle';
      const isSelected = activeTab === n.id;
      const cls = ['wf-node', isOn ? '' : 'disabled', isSelected ? 'selected' : '', st !== 'idle' ? 'status-' + st : ''].filter(Boolean).join(' ');
      parts.push(`<div class="${cls}" role="listitem" data-wf-node="${n.id}" data-wf-num="${n.num}" tabindex="0">
        <div class="wf-node-head">
          <div class="wf-node-badges"><span class="wf-num">${n.num}</span><span class="wf-tag ${n.tagType}">${esc(n.tag)}</span></div>
          <label class="wf-switch" title="${isOn ? '点击停用此节点' : '点击启用此节点'}"><input type="checkbox" data-wf-toggle="${n.id}" ${isOn ? 'checked' : ''} ${running ? 'disabled' : ''} aria-label="启用${esc(n.name)}"><span class="wf-slider"></span></label>
        </div>
        <div class="wf-node-name">${esc(n.name)}</div>
        <div class="wf-node-foot">
          <span class="wf-state"><i class="wf-state-dot"></i>${esc(nodeBadgeText(n))}</span>
          ${n.hasPrompt ? `<button type="button" class="wf-edit-prompt-btn" data-wf-prompt="${n.id}" ${running ? 'disabled' : ''}>提示词</button>` : ''}
        </div>
      </div>`);
      if (idx < NODES.length - 1) {
        const nextNode = NODES[idx + 1];
        const nextSt = nodeRuns[nextNode.id]?.status;
        const edgeActive = st === 'done' && (nextSt === 'running' || nextSt === 'done');
        parts.push(`<div class="wf-edge${edgeActive ? ' active' : ''}" aria-hidden="true"></div>`);
      }
    });
    flowEl.innerHTML = parts.join('');
  }

  function renderPromptPanel() {
    const info = modeInfo(promptMode);
    const curPrompt = promptTextFor(promptMode);
    const savedPrompt = info.prompt || info.defaultPrompt || '';
    const dirty = curPrompt.trim() !== savedPrompt.trim();
    const isCustomized = !!info.customized || curPrompt.trim() !== (info.defaultPrompt || '').trim();
    const isAdmin = !model?.cloudMode || model?.role === 'admin';

    if (modeBar) {
      modeBar.querySelectorAll('[data-direct-mode]').forEach(btn => {
        const active = btn.dataset.directMode === promptMode;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
        btn.disabled = running || importing || savingPrompt;
      });
    }
    if (modeDesc) modeDesc.textContent = info.shortDesc || '';
    if (promptInput && promptInput.value !== curPrompt) promptInput.value = curPrompt;
    if (promptInput) promptInput.disabled = running || importing || savingPrompt;
    if (promptBadge) {
      promptBadge.textContent = dirty ? '有未保存改动' : '已自定义';
      promptBadge.classList.toggle('hidden', !isCustomized && !dirty);
      promptBadge.classList.toggle('pending', dirty);
      promptBadge.classList.toggle('approved', !dirty && isCustomized);
    }
    if (promptSave) {
      promptSave.disabled = running || importing || savingPrompt || !dirty || !isAdmin;
      promptSave.title = isAdmin ? '' : '部员模式下修改仅用于本次审稿；保存全局默认需管理员口令';
    }
    if (promptReset) {
      promptReset.disabled = running || importing || savingPrompt || !isAdmin || (!info.customized && curPrompt.trim() === (info.defaultPrompt || '').trim());
      promptReset.title = isAdmin ? '' : '恢复全局默认提示词需管理员口令';
    }
    if (promptState) {
      promptState.textContent = !isAdmin
        ? '当前为部员模式：可直接修改提示词用于本次审稿；保存为全员默认需管理员口令。'
        : dirty
          ? '已临时修改：本次运行即按此提示词审稿；点击“保存为默认”可长期保留。'
          : info.customized
            ? '当前使用已保存的自定义提示词；随时可继续修改或恢复默认。'
            : '修改后本次审稿直接生效；点击“保存为默认”可长期保留。';
    }
  }

  function renderOfflineHTML(findings) {
    if (!findings?.length) {
      return '<div class="wf-empty-ok">✓ 离线规则扫描完成：未发现命中字词、引号或固定词序的硬性错误。</div>';
    }
    return `<div class="wf-offline-list">${findings.map((f, i) => `<div class="wf-offline-item"><div class="wf-offline-top"><span>#${i + 1} · ${esc(f.category || '离线规则')} · 第 ${Number(f.line || 1)} 行</span><span>${esc(f.id || '')}</span></div><div class="wf-offline-words"><del>${esc(f.original)}</del>${f.replacement !== null ? `<span>→</span><ins>${esc(f.replacement)}</ins>` : '<span class="pill pending">请人工核实</span>'}</div><p class="wf-offline-reason">${esc(f.reason || '请结合语境核对规范表述。')}</p></div>`).join('')}</div>`;
  }

  function formatRichAIReport(raw) {
    const lines = String(raw || '').split('\n');
    return lines.map(line => {
      const trimmed = line.trim();
      if (!trimmed) return '<div class="ai-gap"></div>';
      const safe = esc(line)
        .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
        .replace(/→/g, '<span class="ai-arrow">→</span>')
        .replace(/待人工核实/g, '<span class="ai-verify-tag">待人工核实</span>');
      if (/^【.*(要紧|严重|必须先改|必须先核|政治风险|红线|明显语病|一级|高优)/.test(trimmed)) return `<div class="ai-tier tier-high">${safe}</div>`;
      if (/^【.*(重要|建议调整|建议改顺|表述规范|拗口|重复|二级|中优)/.test(trimmed)) return `<div class="ai-tier tier-mid">${safe}</div>`;
      if (/^【.*(次要|润色|优化|细节|三级|低优)/.test(trimmed)) return `<div class="ai-tier tier-low">${safe}</div>`;
      if (/^【[^】]{2,30}】/.test(trimmed)) return `<div class="ai-tier tier-note">${safe}</div>`;
      return `<div class="ai-line">${safe}</div>`;
    }).join('');
  }

  function renderNodeReportBlock(n, r) {
    const meta = [];
    if (r.model) meta.push(r.model);
    if (r.ms != null) meta.push(`${(r.ms / 1000).toFixed(1)}s`);
    if (r.usage?.total_tokens) meta.push(`${r.usage.total_tokens.toLocaleString()} tokens`);
    if (n.id === 'context' && r.ruleCount != null) meta.push(`覆盖 ${r.ruleCount} 条语境规则`);
    const metaHTML = meta.length ? `<span class="meta">${esc(meta.join(' · '))}</span>` : '';

    if (r.status === 'running') {
      const elapsed = runningStartedAt ? ((Date.now() - runningStartedAt) / 1000).toFixed(1) : '0.0';
      return `<section class="wf-report-block is-running"><div class="wf-report-head"><h3><span class="wf-num">${n.num}</span>${esc(n.name)}</h3><span class="wf-live-timer">● 实时审校中 · <b data-live-clock>${elapsed}s</b></span></div><div class="wf-scan-skeleton" aria-label="正在审校"><div class="wf-skel-line w85"></div><div class="wf-skel-line w95"></div><div class="wf-skel-line w70"></div><div class="wf-skel-line w80"></div></div></section>`;
    }
    if (r.status === 'error') {
      return `<section class="wf-report-block"><div class="wf-report-head"><h3><span class="wf-num">${n.num}</span>${esc(n.name)}</h3><span class="pill pending">未完成</span></div><div class="wf-report-body" style="color:#b91c1c">${esc(r.error || '执行失败')}</div></section>`;
    }
    if (r.status === 'stopped') {
      return `<section class="wf-report-block"><div class="wf-report-head"><h3><span class="wf-num">${n.num}</span>${esc(n.name)}</h3><span class="pill">已手动停止</span></div><div class="wf-report-body">已按你的要求停止运行此节点。</div></section>`;
    }
    if (r.status === 'done') {
      const contentHTML = n.id === 'offline'
        ? renderOfflineHTML(r.findings)
        : `<div class="wf-report-body wf-rich-report">${formatRichAIReport(r.reply || '')}</div>`;
      const truncWarn = r.truncated ? '<div class="notice" style="margin-top:12px">提示：本节点回复已达输出上限，可在「设置与更新」调高单次输出上限后重试。</div>' : '';
      return `<section class="wf-report-block"><div class="wf-report-head"><h3><span class="wf-num">${n.num}</span>${esc(n.name)}</h3>${metaHTML}</div>${contentHTML}${truncWarn}</section>`;
    }
    return '';
  }

  function renderTelemetry() {
    const offEl = $('wf-stat-offline'), ctxEl = $('wf-stat-context'), aiEl = $('wf-stat-ai');
    if (!model) return;
    const active = (model.rules || []).filter(r => !(model.disabled || []).includes(r.id) && (!r.id.startsWith('C_') || (r.status === 'approved' && ruleSourcesReady(r))));
    const semantic = active.filter(r => r.kind === 'ai').length;
    if (offEl) offEl.textContent = `${active.length - semantic} 条`;
    if (ctxEl) ctxEl.textContent = `${semantic} 条`;
    if (aiEl) {
      aiEl.textContent = model.ai?.hasKey ? (model.ai.model || 'DeepSeek 就绪') : '待配置密钥';
      aiEl.classList.toggle('ready', !!model.ai?.hasKey);
      aiEl.closest('.wf-tele-item')?.classList.toggle('is-warn', !model.ai?.hasKey);
    }
  }

  function renderResults() {
    if (!resultTabsEl) return;
    const visibleNodes = NODES.filter(n => enabled.has(n.id) || nodeRuns[n.id]);
    if (activeTab !== 'all' && !visibleNodes.some(n => n.id === activeTab)) {
      activeTab = visibleNodes[0]?.id || 'all';
    }

    const tabs = visibleNodes.map(n => {
      const r = nodeRuns[n.id];
      let badge = '';
      if (r?.status === 'running') badge = '<span class="wf-rtab-badge run">运行中</span>';
      else if (r?.status === 'error') badge = '<span class="wf-rtab-badge warn">失败</span>';
      else if (r?.status === 'done') {
        if (n.id === 'offline') badge = `<span class="wf-rtab-badge ${r.findings?.length ? 'warn' : 'ok'}">${r.findings?.length || 0}处</span>`;
        else badge = '<span class="wf-rtab-badge ok">完成</span>';
      }
      return `<button type="button" role="tab" class="wf-rtab${activeTab === n.id ? ' active' : ''}" data-wf-rtab="${n.id}" aria-selected="${activeTab === n.id}">${n.num} ${esc(n.name)}${badge}</button>`;
    });
    if (visibleNodes.length > 1) {
      tabs.push(`<button type="button" role="tab" class="wf-rtab${activeTab === 'all' ? ' active' : ''}" data-wf-rtab="all" aria-selected="${activeTab === 'all'}">全部汇总</button>`);
    }
    resultTabsEl.innerHTML = tabs.join('');

    const box = $('direct-response');
    const hasAnyRun = Object.keys(nodeRuns).length > 0;
    const hasAnyDone = anyDone();

    if (!hasAnyRun) {
      box.classList.remove('has-result');
      box.textContent = '各节点独立输出完整意见，不压缩字数；点击上方节点即可切换查看。';
    } else if (activeTab === 'all') {
      const html = visibleNodes.map(n => nodeRuns[n.id] ? renderNodeReportBlock(n, nodeRuns[n.id]) : '').filter(Boolean).join('');
      box.classList.toggle('has-result', !!html);
      box.innerHTML = html || '<p class="hint">等待节点运行结果…</p>';
    } else {
      const targetNode = NODES.find(n => n.id === activeTab);
      const r = targetNode && nodeRuns[targetNode.id];
      if (targetNode && r) {
        box.classList.add('has-result');
        box.innerHTML = renderNodeReportBlock(targetNode, r);
      } else {
        box.classList.remove('has-result');
        box.textContent = `「${targetNode ? targetNode.name : ''}」尚未运行，点击左侧开始审稿即可查看。`;
      }
    }

    const currentDone = activeTab === 'all' ? hasAnyDone : nodeRuns[activeTab]?.status === 'done';
    if (copyCurrentBtn) copyCurrentBtn.disabled = !currentDone;
    if (copyAllBtn) copyAllBtn.disabled = !hasAnyDone;
    if (exportBtn) exportBtn.disabled = !hasAnyDone;

    const totalTokens = NODES.reduce((sum, n) => sum + (nodeRuns[n.id]?.usage?.total_tokens || 0), 0);
    const doneCount = NODES.filter(n => nodeRuns[n.id]?.status === 'done').length;
    $('direct-meta').textContent = hasAnyDone
      ? `已完成 ${doneCount} 个节点${totalTokens ? ` · 合计 ${totalTokens.toLocaleString()} tokens` : ''}`
      : '';
    $('direct-meta').classList.toggle('hidden', !hasAnyDone);
  }

  function render() {
    renderTelemetry();
    renderFlow();
    renderPromptPanel();
    renderResults();

    const overLimit = draft.value.length > 50000;
    $('direct-count').textContent = `${draft.value.length.toLocaleString()} / 50,000 字`;
    draft.disabled = running || importing;
    send.disabled = running || importing || overLimit || enabled.size === 0;
    if (importer) importer.disabled = running || importing;
    if (demoBtn) demoBtn.disabled = running || importing;
    if (webImportBtn) webImportBtn.disabled = running || importing;
    if (stopBtn) {
      stopBtn.classList.toggle('hidden', !running);
      stopBtn.disabled = !running || stopRequested;
      stopBtn.textContent = stopRequested ? '正在等待当前节点结束…' : '■ 停止后续节点';
    }
    form.setAttribute('aria-busy', String(running || importing));
    send.textContent = running ? '工作流运行中…' : `▶ 开始一键审稿（${enabled.size} 个节点）`;

    const warnings = [];
    if (overLimit) warnings.push('稿件超过50,000字，请缩短后发送；当前文字仍保留。');
    if (enabled.size === 0) warnings.push('请至少在上方工作流画布中启用 1 个审校节点。');
    if (lastDraft && anyDone() && lastDraft !== draft.value) warnings.push('稿件已改动，右侧保留的是上一次的审稿报告，可重新点击「开始一键审稿」。');
    $('direct-warning').textContent = warnings.join('\n');
    $('direct-warning').classList.toggle('hidden', !warnings.length);
  }

  // Event bindings: Workflow Canvas
  if (flowEl) {
    flowEl.addEventListener('change', e => {
      const toggle = e.target.closest('[data-wf-toggle]');
      if (!toggle || running) return;
      const id = toggle.dataset.wfToggle;
      if (toggle.checked) {
        enabled.add(id);
        activeTab = id;
        if (FALLBACK_MODES[id]) promptMode = id;
      } else {
        enabled.delete(id);
      }
      error();
      render();
    });
    flowEl.addEventListener('click', e => {
      if (e.target.closest('.wf-switch')) return;
      const editBtn = e.target.closest('[data-wf-prompt]');
      if (editBtn) {
        const id = editBtn.dataset.wfPrompt;
        promptMode = id;
        if (promptBox) promptBox.open = true;
        render();
        promptInput?.focus();
        return;
      }
      const card = e.target.closest('[data-wf-node]');
      if (card) {
        const id = card.dataset.wfNode;
        activeTab = id;
        if (FALLBACK_MODES[id]) promptMode = id;
        render();
      }
    });
  }

  document.querySelectorAll('[data-wf-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (running || importing) return;
      const key = btn.dataset.wfPreset;
      const list = PRESETS[key];
      if (!list) return;
      enabled = new Set(list);
      activeTab = list[list.length - 1];
      const aiNode = [...list].reverse().find(id => FALLBACK_MODES[id]);
      if (aiNode) promptMode = aiNode;
      error();
      render();
    });
  });

  if (resultTabsEl) {
    resultTabsEl.addEventListener('click', e => {
      const btn = e.target.closest('[data-wf-rtab]');
      if (!btn) return;
      activeTab = btn.dataset.wfRtab;
      if (FALLBACK_MODES[activeTab]) promptMode = activeTab;
      render();
    });
  }

  // Prompt Editor bindings
  if (modeBar) {
    modeBar.addEventListener('click', e => {
      const btn = e.target.closest('[data-direct-mode]');
      if (!btn || running || importing || savingPrompt) return;
      promptMode = btn.dataset.directMode;
      error();
      render();
    });
  }
  if (promptInput) {
    promptInput.addEventListener('input', () => {
      editedPrompts[promptMode] = promptInput.value;
      error();
      render();
    });
  }
  if (promptSave) {
    promptSave.addEventListener('click', async () => {
      if (running || importing || savingPrompt) return;
      const value = promptTextFor(promptMode).trim();
      if (!value) { error('审稿提示词不能为空；如需还原请点击“恢复默认提示词”。'); promptInput?.focus(); return; }
      savingPrompt = true; error(); render();
      try {
        const res = await api('/api/ai/direct-review/prompt', { mode: promptMode, prompt: value });
        if (model && res.directReviewModes) model.directReviewModes = res.directReviewModes;
        delete editedPrompts[promptMode];
        toast(`「${modeInfo(promptMode).label}」提示词已保存为默认`);
      } catch (e) { error(e.message); }
      finally { savingPrompt = false; render(); }
    });
  }
  if (promptReset) {
    promptReset.addEventListener('click', async () => {
      if (running || importing || savingPrompt) return;
      savingPrompt = true; error(); render();
      try {
        const res = await api('/api/ai/direct-review/prompt', { mode: promptMode, reset: true });
        if (model && res.directReviewModes) model.directReviewModes = res.directReviewModes;
        delete editedPrompts[promptMode];
        toast(`「${modeInfo(promptMode).label}」已恢复为默认提示词`);
      } catch (e) { error(e.message); }
      finally { savingPrompt = false; render(); }
    });
  }

  if (stopBtn) {
    stopBtn.addEventListener('click', () => {
      if (!running) return;
      stopRequested = true;
      $('direct-status').textContent = '已请求停止，当前节点结束后将不再运行后续节点…';
      render();
    });
  }

  if (demoBtn) {
    demoBtn.addEventListener('click', () => {
      if (running || importing) return;
      draft.value = '党建引领|应用经济学院开展基层党务与数字经济专题学习会\n\n2026年11月20日，在国家教育部相关指导精神下，中国社会科学院大学应用经济学院组织师生围绕一带一路、双碳目标、战略型新兴产业及降费减税政策开展专题交流，倡导广大青年坚持终生学习。会上指出，分团委是先进青年组织，要引导青年树立正确的人生观、世界观、价值观。讨论环节，有同学提议与校外单位组建跨校党建联盟或功能型党组织开展联建共建。\n\n供稿：张同学';
      error();
      $('direct-status').textContent = '已填入综合测试样文（含离线错词、语境风险与新闻稿规范要点），可直接点击「开始一键审稿」。';
      render();
    });
  }

  // Main Workflow Execution + Ctrl+Enter shortcut
  draft.addEventListener('input', () => { error(); render(); });
  draft.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !running && !importing && !savingPrompt) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (running || importing || savingPrompt) return;
    const text = draft.value;
    if (!text.trim()) { error('请先放入稿件。'); draft.focus(); return; }
    if (text.length > 50000) { error('稿件不能超过50,000字。'); return; }

    const queue = NODES.filter(n => enabled.has(n.id));
    if (!queue.length) { error('请至少在上方工作流画布中启用 1 个审校节点。'); return; }

    const needsAI = queue.some(n => n.needsAI);
    if (needsAI && !model?.ai?.hasKey) {
      navigate('settings');
      toast('已勾选 AI 节点，请先填写并保存 DeepSeek API 密钥（或仅勾选「① 离线规则初校」离线检查）');
      return;
    }

    running = true;
    stopRequested = false;
    lastDraft = text;
    nodeRuns = {};
    for (const n of queue) nodeRuns[n.id] = { status: 'idle' };
    activeTab = queue[0].id;
    error();
    render();

    let offlineTerms = [];
    let completed = 0;
    let failed = 0;
    clearInterval(runClockTimer);
    runClockTimer = setInterval(() => {
      if (!runningStartedAt) return;
      const sec = ((Date.now() - runningStartedAt) / 1000).toFixed(1) + 's';
      document.querySelectorAll('[data-live-clock]').forEach(el => { el.textContent = sec; });
    }, 100);

    try {
      for (let i = 0; i < queue.length; i++) {
        const n = queue[i];
        if (stopRequested) {
          nodeRuns[n.id] = { status: 'stopped' };
          continue;
        }
        runningNodeId = n.id;
        runningStartedAt = Date.now();
        nodeRuns[n.id] = { status: 'running' };
        if (i === 0 || activeTab === queue[i - 1]?.id) activeTab = n.id;
        $('direct-status').textContent = `正在运行节点 [${i + 1}/${queue.length}] ${n.num} ${n.name}…`;
        render();
        const t0 = runningStartedAt;
        try {
          if (n.id === 'offline') {
            const data = await api('/api/scan', { text });
            const findings = data.findings || [];
            offlineTerms = [...new Set(findings.map(f => f.original).filter(Boolean))].slice(0, 20);
            nodeRuns[n.id] = { status: 'done', findings, ms: Date.now() - t0, saved: new Date().toLocaleString('zh-CN') };
          } else if (n.id === 'context') {
            const data = await api('/api/ai/context-rules-review', { text });
            nodeRuns[n.id] = { status: 'done', ...data, ms: Date.now() - t0, saved: new Date().toLocaleString('zh-CN') };
          } else {
            const customPrompt = promptTextFor(n.id).trim();
            const data = await api('/api/ai/direct-review', { text, mode: n.id, prompt: customPrompt, skipTerms: offlineTerms });
            nodeRuns[n.id] = { status: 'done', ...data, ms: Date.now() - t0, saved: new Date().toLocaleString('zh-CN') };
          }
          completed++;
          activeTab = n.id;
        } catch (err) {
          failed++;
          nodeRuns[n.id] = { status: 'error', error: err.message || '执行失败', ms: Date.now() - t0 };
        }
        render();
      }
      if (stopRequested) {
        $('direct-status').textContent = `已停止后续节点：已完成 ${completed} 个节点${failed ? `，${failed} 个失败` : ''}。`;
      } else if (failed) {
        $('direct-status').textContent = `工作流结束：成功 ${completed} 个节点，${failed} 个节点未完成；点击各节点可查看详情。`;
      } else {
        $('direct-status').textContent = `全部 ${completed} 个审校节点已完成！点击上方任意节点查看完整独立报告，或一键复制全部意见。`;
      }
    } finally {
      clearInterval(runClockTimer);
      runningNodeId = '';
      runningStartedAt = 0;
      running = false;
      stopRequested = false;
      render();
    }
  });

  importer.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async e => {
    const file = e.target.files[0]; e.target.value = ''; if (!file || running || importing) return;
    importing = true; error(); $('direct-status').textContent = '正在提取文件文字，不会自动发送给 AI。'; render();
    try {
      const parsed = await parseSelectedFile(file);
      if (!parsed.text?.trim()) throw new Error('文件没有可用文字，请直接粘贴正文。');
      if (parsed.text.length > 50000) throw new Error('文件正文超过50,000字，请选取需要审稿的部分粘贴。');
      draft.value = parsed.text;
      $('direct-status').textContent = '稿件已导入，在上方确认审校节点后点击「开始一键审稿」。';
    } catch (e) { error(e.message); $('direct-status').textContent = '文件未导入，原有稿件保留。'; }
    finally { importing = false; render(); }
  });

  function flashCopied(btn, originalLabel) {
    if (!btn) return;
    btn.textContent = '✓ 已复制';
    btn.classList.add('copied-ok');
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => { btn.textContent = originalLabel; btn.classList.remove('copied-ok'); }, 1800);
  }
  if (copyCurrentBtn) {
    copyCurrentBtn.addEventListener('click', async () => {
      const text = activeTab === 'all' ? buildCombinedPlain() : plainTextForNode(NODES.find(n => n.id === activeTab) || {});
      if (!text) return;
      try { await navigator.clipboard.writeText(text); flashCopied(copyCurrentBtn, '复制本页'); toast('当前节点意见已复制'); }
      catch { error('浏览器未允许自动复制，请手动选中文字复制。'); }
    });
  }
  if (copyAllBtn) {
    copyAllBtn.addEventListener('click', async () => {
      const text = buildCombinedPlain();
      if (!text) return;
      try { await navigator.clipboard.writeText(text); flashCopied(copyAllBtn, '复制全部意见'); toast('全部节点汇总意见已复制'); }
      catch { error('浏览器未允许自动复制，请手动选中文字复制。'); }
    });
  }
  if (exportBtn) {
    exportBtn.addEventListener('click', () => {
      const md = buildCombinedMarkdown();
      if (!md) return;
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      download(`懒人一键审稿报告_${stamp}.md`, md, 'text/markdown;charset=utf-8');
      toast('已导出完整审稿报告 (.md)');
    });
  }

  // Public cross-page integration hooks
  window.setDirectReviewMode = modeId => {
    if (running || importing) return;
    if (modeId === 'college-doc') {
      enabled = new Set(PRESETS.doc);
      promptMode = 'college-doc';
      activeTab = 'college-doc';
    } else if (modeId === 'college-news') {
      enabled = new Set(PRESETS.news);
      promptMode = 'college-news';
      activeTab = 'college-news';
    } else {
      enabled = new Set(PRESETS.general);
      promptMode = 'general';
      activeTab = 'general';
    }
    error();
    render();
  };
  window.syncDirectReviewModes = () => render();
  window.loadDraftIntoDirectReview = text => {
    if (running || importing) return;
    draft.value = String(text || '');
    error();
    $('direct-status').textContent = '已从「稿件审校」带入稿件，在上方勾选需要的审校节点后即可开始。';
    render();
  };
  window.clearDirectReviewDraft = () => {
    draft.value = '';
    lastDraft = '';
    nodeRuns = {};
    for (const k of Object.keys(editedPrompts)) delete editedPrompts[k];
    error();
    $('direct-status').textContent = '在上方自由开关任意审校节点，放入稿件后点击「开始一键审稿」。';
    render();
  };

  // Bookmarklet & WeChat / Webpage One-Click Import
  function buildBookmarkletHref() {
    const target = window.location.origin;
    const fn = `(function(){try{var T=${JSON.stringify(target)};var cl=function(s){return String(s||'').replace(/\\r\\n?/g,'\\n').replace(/[ \\t]+\\n/g,'\\n').replace(/\\n{3,}/g,'\\n\\n').trim();};var sel=cl(window.getSelection?window.getSelection().toString():'');var title='',src='',txt='';var wx=document.getElementById('js_content');if(wx){title=cl((document.getElementById('activity-name')||{}).innerText||(document.querySelector('meta[property="og:title"]')||{}).content||document.title);src=cl((document.getElementById('js_name')||document.querySelector('.profile_nickname')||{}).innerText);if(sel.length>=20){txt=sel;}else{var c=wx.cloneNode(true);c.querySelectorAll('script,style,noscript,iframe,svg,.qr_code_pc,.reward_area,.like_area,.js_ad_link,.mp_profile_iframe_wrp,.appmsg_card_context,.rich_media_tool').forEach(function(n){n.remove();});c.querySelectorAll('br').forEach(function(b){b.replaceWith('\\n');});c.querySelectorAll('p,section,div,li,h1,h2,h3,h4,tr,blockquote').forEach(function(b){b.append('\\n');});txt=cl(c.innerText||c.textContent);}}else{title=cl((document.querySelector('h1')||{}).innerText||document.title);if(sel.length>=20){txt=sel;}else{var sels=['#UCAP-CONTENT','#zoom','#content_area','#articleContent','.TRS_Editor','.article-content','.article_content','article','main'];var root=null;for(var i=0;i<sels.length;i++){var el=document.querySelector(sels[i]);if(el&&cl(el.innerText).length>120){root=el;break;}}var clone=(root||document.body).cloneNode(true);clone.querySelectorAll('script,style,nav,footer,header,aside,noscript,iframe,form,svg').forEach(function(n){n.remove();});txt=cl(clone.innerText||clone.textContent);}}if(!txt||txt.length<10){alert('未提取到文章正文，请先打开具体推文页面后再点此按钮。');return;}if(txt.length>46000)txt=txt.slice(0,46000);var payload=JSON.stringify({title:title.slice(0,200),source:src.slice(0,80),url:location.href.slice(0,500),text:txt});var bytes=new TextEncoder().encode(payload);var bin='';for(var j=0;j<bytes.length;j+=8192){bin+=String.fromCharCode.apply(null,bytes.subarray(j,j+8192));}var b64=btoa(bin).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');window.open(T+'/#clip='+b64,'swu_review_workbench');}catch(e){alert('一键送审失败：'+(e&&e.message?e.message:e));}})();`;
    return 'javascript:' + fn;
  }

  function decodeClipToken(token) {
    const pad = token.length % 4 ? '='.repeat(4 - (token.length % 4)) : '';
    const b64 = token.replace(/-/g, '+').replace(/_/g, '/') + pad;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder('utf-8').decode(bytes));
  }

  function applyImportedArticle(clip, viaLabel = '一键送审') {
    if (!clip || !clip.text) return false;
    const title = String(clip.title || '').trim();
    const body = String(clip.text || '').trim();
    const combined = (title && !body.startsWith(title) ? `${title}\n\n${body}` : body).slice(0, 50000);
    draft.value = combined;
    error();
    const srcText = clip.source ? `（${clip.source}）` : '';
    const titleText = title ? `《${title.slice(0, 40)}${title.length > 40 ? '…' : ''}》` : '网页正文';
    $('direct-status').textContent = `已通过${viaLabel}导入 ${titleText}${srcText}，共 ${combined.length.toLocaleString()} 字，可直接点击「开始一键审稿」。`;
    if (typeof navigate === 'function') navigate('direct-review');
    render();
    toast(`已导入${titleText}，可直接开审`);
    return true;
  }

  function consumeIncomingClip() {
    try {
      const h = location.hash || '';
      if (h.startsWith('#clip=')) {
        const parsed = decodeClipToken(h.slice(6));
        if (parsed && parsed.text) sessionStorage.setItem('review_pending_clip', JSON.stringify(parsed));
        history.replaceState(null, '', location.pathname + location.search);
      }
      const raw = sessionStorage.getItem('review_pending_clip');
      if (!raw) return;
      const clip = JSON.parse(raw);
      sessionStorage.removeItem('review_pending_clip');
      applyImportedArticle(clip, '收藏夹一键送审');
    } catch {
      try { history.replaceState(null, '', location.pathname + location.search); } catch {}
    }
  }

  function openWebImportModal() {
    if (running || importing) return;
    const href = buildBookmarkletHref();
    const isLocal = /^http:\/\/127\.0\.0\.1/.test(window.location.origin);
    const body = `
      <div class="clipper-section">
        <div class="clipper-head"><span class="pill approved">推荐 · 不受微信反爬影响</span><h3>方式一：书签栏「一键送审」</h3></div>
        <ol class="clipper-steps">
          <li>按 <code>Ctrl + Shift + B</code> 显示浏览器顶部书签栏；</li>
          <li>鼠标按住下方蓝色按钮，直接拖进书签栏松手（只需拖一次；也可点右侧复制代码手动新建书签）；</li>
          <li>在微信推文页点右上角<strong>复制链接</strong>，粘贴到<strong>电脑浏览器</strong>打开，再点一下书签栏里的按钮即可自动送审。</li>
        </ol>
        <div class="clipper-drag-row">
          <a id="clipper-drag-link" class="clipper-drag-btn" draggable="true">✦ 送去宣传部审校</a>
          <button type="button" id="clipper-copy-code">复制书签代码</button>
        </div>
        <p class="hint"><strong>实质说明：</strong>它就是往浏览器书签栏里放了一个“一键把文章发回审校工作台”的小快捷按钮。推荐先用电脑浏览器打开公众号文章再点它——微信自带页面容易触发反爬验证，浏览器打开后点书签 100% 稳定秒传${isLocal ? `（当前绑定本机 ${esc(window.location.origin)}，使用前保持工具打开）` : ''}。</p>
        <details class="clipper-guide" id="clipper-guide-box" open>
          <summary>查看图文步骤：怎么把微信推文放到浏览器里打开</summary>
          <p class="hint">在电脑微信打开推文后，点击顶部菜单里的<strong>「复制链接」</strong>，再粘贴到电脑浏览器地址栏回车打开，最后点击书签栏里的<strong>「✦ 送去宣传部审校」</strong>即可（若先在正文里划选一段文字再点，则只送审选中部分）。</p>
          <img class="clipper-guide-img" src="/clipper-guide.png" alt="在微信推文页面点击复制链接并用电脑浏览器打开示意图">
        </details>
      </div>
      <div class="clipper-section">
        <div class="clipper-head"><span class="pill">备用直读</span><h3>方式二：粘贴网页链接直接读取</h3></div>
        <div class="clipper-url-row">
          <input id="clipper-url-input" type="url" placeholder="粘贴公众号文章或学校官网新闻链接（https://...）">
          <button type="button" class="primary" id="clipper-url-fetch">读取并填入</button>
        </div>
        <p id="clipper-url-msg" class="hint">普通新闻网可直接读取；公众号链接如遇微信反爬验证，请直接使用上方方式一。</p>
      </div>`;
    dialog('公众号 / 网页一键导入', body, async () => {}, '关闭');
    const dragLink = $('clipper-drag-link');
    if (dragLink) {
      dragLink.setAttribute('href', href);
      dragLink.addEventListener('click', e => {
        e.preventDefault();
        toast('按住蓝色按钮直接拖到浏览器书签栏松手即可，以后在公众号网页点它就能一键送审');
      });
    }
    const copyBtn = $('clipper-copy-code');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(href); flashCopied(copyBtn, '复制书签代码'); toast('已复制书签代码，可在书签栏右键「添加网页」粘贴到网址栏'); }
        catch { toast('复制失败，请直接按住左侧蓝色按钮拖到书签栏'); }
      });
    }
    const fetchBtn = $('clipper-url-fetch');
    const urlInput = $('clipper-url-input');
    const urlMsg = $('clipper-url-msg');
    if (fetchBtn && urlInput) {
      const runFetch = async () => {
        const u = urlInput.value.trim();
        if (!u) { urlMsg.textContent = '请先粘贴要读取的网页链接。'; urlInput.focus(); return; }
        fetchBtn.disabled = true; fetchBtn.textContent = '读取中…'; urlMsg.textContent = '正在尝试提取网页正文…';
        try {
          const data = await api('/api/webpage/extract', { url: u });
          if ($('modal')?.open) $('modal').close();
          applyImportedArticle(data, '网页链接直读');
        } catch (e) {
          urlMsg.textContent = e.message || '读取失败，请改用上方方式一（浏览器书签一键送审）。';
        } finally {
          fetchBtn.disabled = false; fetchBtn.textContent = '读取并填入';
        }
      };
      fetchBtn.addEventListener('click', runFetch);
      urlInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); runFetch(); } });
    }
  }

  if (webImportBtn) webImportBtn.addEventListener('click', openWebImportModal);
  window.addEventListener('hashchange', consumeIncomingClip);

  render();
  consumeIncomingClip();
})();
