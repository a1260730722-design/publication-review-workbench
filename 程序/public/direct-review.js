'use strict';
(() => {
  const draft = $('direct-draft'), form = $('direct-form'), send = $('direct-send'), importer = $('direct-import'), fileInput = $('direct-file');
  const modeBar = $('direct-mode-bar'), modeDesc = $('direct-mode-desc');
  const promptInput = $('direct-prompt-input'), promptSave = $('direct-prompt-save'), promptReset = $('direct-prompt-reset'), promptBadge = $('direct-prompt-badge'), promptState = $('direct-prompt-state');
  const FALLBACK_MODES = {
    general: {
      id: 'general',
      label: '通用新闻稿',
      shortDesc: '按问题轻重分级报告，要紧问题优先（支持自定义提示词）',
      placeholder: '在这里粘贴标题和正文。AI会直接阅读稿件，不检索本机资料或规则库。',
      defaultPrompt: '请你作为高校宣传部资深审校，按“先要紧、后次要”的轻重顺序分层报告新闻稿问题。',
      prompt: '请你作为高校宣传部资深审校，按“先要紧、后次要”的轻重顺序分层报告新闻稿问题。',
      customized: false
    },
    'college-news': {
      id: 'college-news',
      label: '本院新闻稿规范',
      shortDesc: '按本院新闻稿规范分主次报告（支持自定义提示词）',
      placeholder: '在这里粘贴学院新闻稿（建议包含标题、正文及末尾供稿/拍摄署名），AI 将对照《应用经济学院团委新闻稿写作规范》按主次轻重逐项检查。',
      defaultPrompt: '请依据《应用经济学院团委新闻稿写作规范与模板》按主次轻重审校这份新闻稿。',
      prompt: '请依据《应用经济学院团委新闻稿写作规范与模板》按主次轻重审校这份新闻稿。',
      customized: false
    },
    'college-doc': {
      id: 'college-doc',
      label: '本院公文规范',
      shortDesc: '按本院非红头公文规范分主次报告（支持自定义提示词）',
      placeholder: '在这里粘贴公文正文（建议包含标题、主送机关、正文、附件说明及落款日期），AI 将对照学院非红头公文格式规范按主次轻重检查。',
      defaultPrompt: '请依据《公文格式 - 应用经济学院 - 非红头》规范按主次轻重审校这份公文。',
      prompt: '请依据《公文格式 - 应用经济学院 - 非红头》规范按主次轻重审校这份公文。',
      customized: false
    }
  };

  let sending = false, importing = false, savingPrompt = false, result = null, mode = 'general';
  const editedPrompts = {};

  function currentModeInfo() {
    const list = model?.directReviewModes;
    if (Array.isArray(list)) {
      const hit = list.find(m => m.id === mode);
      if (hit) return hit;
    }
    return FALLBACK_MODES[mode] || FALLBACK_MODES.general;
  }

  function activePromptText() {
    const info = currentModeInfo();
    return Object.prototype.hasOwnProperty.call(editedPrompts, mode) ? editedPrompts[mode] : (info.prompt || info.defaultPrompt || '');
  }

  function error(message = '') { $('direct-error').textContent = message; $('direct-error').classList.toggle('hidden', !message); }

  function renderMode() {
    const info = currentModeInfo();
    const curPrompt = activePromptText();
    const savedPrompt = info.prompt || info.defaultPrompt || '';
    const dirty = curPrompt.trim() !== savedPrompt.trim();
    const isCustomized = !!info.customized || curPrompt.trim() !== (info.defaultPrompt || '').trim();

    if (modeBar) {
      modeBar.querySelectorAll('[data-direct-mode]').forEach(btn => {
        const active = btn.dataset.directMode === mode;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-checked', String(active));
        btn.disabled = sending || importing || savingPrompt;
      });
    }
    if (modeDesc) modeDesc.textContent = info.shortDesc || '';
    if (info.placeholder) draft.placeholder = info.placeholder;
    if (promptInput && promptInput.value !== curPrompt) promptInput.value = curPrompt;
    if (promptInput) promptInput.disabled = sending || importing || savingPrompt;
    if (promptBadge) {
      promptBadge.textContent = dirty ? '有未保存改动' : '已自定义';
      promptBadge.classList.toggle('hidden', !isCustomized && !dirty);
      promptBadge.classList.toggle('pending', dirty);
      promptBadge.classList.toggle('approved', !dirty && isCustomized);
    }
    const isAdmin = !model?.cloudMode || model?.role === 'admin';
    if (promptSave) {
      promptSave.disabled = sending || importing || savingPrompt || !dirty || !isAdmin;
      promptSave.title = isAdmin ? '' : '部员模式下修改仅用于本次审稿；保存全局默认需管理员口令';
    }
    if (promptReset) {
      promptReset.disabled = sending || importing || savingPrompt || !isAdmin || (!info.customized && curPrompt.trim() === (info.defaultPrompt || '').trim());
      promptReset.title = isAdmin ? '' : '恢复全局默认提示词需管理员口令';
    }
    if (promptState) {
      promptState.textContent = !isAdmin
        ? '当前为部员模式：可直接修改提示词用于本次审稿；保存为全员默认需管理员口令。'
        : dirty
          ? '已临时修改：本次发送即按此提示词审稿；点击“保存为本机默认”可长期保留。'
          : info.customized
            ? '当前使用已保存的自定义提示词；随时可继续修改或恢复默认。'
            : '修改后本次审稿直接生效；点击“保存为本机默认”可长期保留。';
    }
  }

  function render() {
    renderMode();
    const overLimit = draft.value.length > 50000;
    $('direct-count').textContent = `${draft.value.length.toLocaleString()} / 50,000 字`;
    draft.disabled = sending || importing; send.disabled = sending || importing || overLimit; importer.disabled = sending || importing;
    form.setAttribute('aria-busy', String(sending || importing));
    send.textContent = sending ? 'AI 正在审稿…' : '发送给 AI 审稿 →';
    $('direct-copy').disabled = !result;
    const changed = result && result.draft !== draft.value;
    const modeChanged = result && (result.mode || 'general') !== mode;
    const promptChanged = result && (result.prompt || '') !== activePromptText().trim();
    const warnings = [];
    if (overLimit) warnings.push('稿件超过50,000字，请缩短后发送；当前文字仍保留。');
    if (changed) warnings.push('稿件已改动，下方保留的是上一次的意见，请重新发送审稿。');
    else if (modeChanged) warnings.push('审稿标准已切换，下方保留的是上一次的意见，可重新发送审稿。');
    else if (promptChanged) warnings.push('审稿提示词已修改，下方保留的是上一次的意见，可重新发送审稿。');
    if (result?.truncated) warnings.push('本次回答达到输出上限，下方仅为已收到的部分意见，尚未完成。可提高设置中的输出上限，或缩短稿件后重新发送。');
    $('direct-warning').textContent = warnings.join('\n'); $('direct-warning').classList.toggle('hidden', !warnings.length);
    $('direct-response').textContent = result?.reply || 'AI 将按主次轻重逐条给出原句、建议改法和理由，供你核对。';
    $('direct-response').classList.toggle('has-result', !!result);
    const modeTag = result?.modeLabel ? `${result.modeLabel} · ` : '';
    $('direct-meta').textContent = result ? `${modeTag}${result.model} · ${result.saved}${result.usage?.total_tokens ? ` · ${result.usage.total_tokens.toLocaleString()} tokens` : ''}` : '';
    $('direct-meta').classList.toggle('hidden', !result);
  }

  function setMode(nextMode) {
    if (sending || importing || savingPrompt) return;
    if (!FALLBACK_MODES[nextMode] && !(model?.directReviewModes || []).some(m => m.id === nextMode)) nextMode = 'general';
    mode = nextMode;
    error();
    render();
  }
  window.setDirectReviewMode = setMode;
  window.syncDirectReviewModes = () => render();
  window.loadDraftIntoDirectReview = text => {
    if (sending || importing) return;
    draft.value = String(text || '');
    error();
    $('direct-status').textContent = '已从「稿件审校」带入稿件，请选择审稿标准后点击“发送给 AI 审稿”。';
    render();
  };
  window.clearDirectReviewDraft = () => {
    draft.value = '';
    result = null;
    for (const k of Object.keys(editedPrompts)) delete editedPrompts[k];
    error();
    $('direct-status').textContent = '等待发送稿件。';
    render();
  };

  if (modeBar) {
    modeBar.addEventListener('click', e => {
      const btn = e.target.closest('[data-direct-mode]');
      if (btn) setMode(btn.dataset.directMode);
    });
  }

  if (promptInput) {
    promptInput.addEventListener('input', () => {
      editedPrompts[mode] = promptInput.value;
      error();
      render();
    });
  }

  if (promptSave) {
    promptSave.addEventListener('click', async () => {
      if (sending || importing || savingPrompt) return;
      const value = activePromptText().trim();
      if (!value) { error('审稿提示词不能为空；如需还原请点击“恢复默认提示词”。'); promptInput?.focus(); return; }
      savingPrompt = true; error(); render();
      try {
        const res = await api('/api/ai/direct-review/prompt', { mode, prompt: value });
        if (model && res.directReviewModes) model.directReviewModes = res.directReviewModes;
        delete editedPrompts[mode];
        toast(`「${currentModeInfo().label}」提示词已保存为本机默认`);
      } catch (e) { error(e.message); }
      finally { savingPrompt = false; render(); }
    });
  }

  if (promptReset) {
    promptReset.addEventListener('click', async () => {
      if (sending || importing || savingPrompt) return;
      savingPrompt = true; error(); render();
      try {
        const res = await api('/api/ai/direct-review/prompt', { mode, reset: true });
        if (model && res.directReviewModes) model.directReviewModes = res.directReviewModes;
        delete editedPrompts[mode];
        toast(`「${currentModeInfo().label}」已恢复为默认提示词`);
      } catch (e) { error(e.message); }
      finally { savingPrompt = false; render(); }
    });
  }

  draft.addEventListener('input', () => { error(); render(); });
  form.addEventListener('submit', async e => {
    e.preventDefault(); if (sending || importing || savingPrompt) return;
    const text = draft.value;
    const customPrompt = activePromptText().trim();
    if (!text.trim()) { error('请先放入稿件。'); draft.focus(); return; }
    if (text.length > 50000) { error('稿件不能超过50,000字。'); return; }
    if (!customPrompt) { error('审稿提示词不能为空，请填写提示词或恢复默认。'); return; }
    if (!model?.ai?.hasKey) { navigate('settings'); toast('请先填写并保存 DeepSeek API 密钥，再到AI全文审稿发送稿件'); return; }
    const info = currentModeInfo();
    sending = true; error(); $('direct-status').textContent = `正在按「${info.label}」等待 DeepSeek 返回意见，请稍候；可以切换页面，返回后继续查看。`; render();
    try {
      const data = await api('/api/ai/direct-review', { text, mode, prompt: customPrompt });
      result = { ...data, draft: text, mode: data.mode || mode, modeLabel: data.modeLabel || info.label, prompt: customPrompt, saved: new Date().toLocaleString('zh-CN') };
      $('direct-status').textContent = data.truncated ? '已收到部分意见，请查看下方提示。' : `已按「${result.modeLabel}」返回审稿意见，请逐条核对。`;
    } catch (e) { error(e.message); $('direct-status').textContent = '本次审稿未完成，稿件已保留，可重试。'; }
    finally { sending = false; render(); }
  });
  importer.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async e => {
    const file = e.target.files[0]; e.target.value = ''; if (!file || sending || importing) return;
    importing = true; error(); $('direct-status').textContent = '正在本机提取文件文字，不会自动发送给 AI。'; render();
    try {
      const parsed = await parseSelectedFile(file);
      if (!parsed.text?.trim()) throw new Error('文件没有可用文字，请直接粘贴正文。');
      if (parsed.text.length > 50000) throw new Error('文件正文超过50,000字，请选取需要审稿的部分粘贴。');
      draft.value = parsed.text; $('direct-status').textContent = '稿件已导入，核对后点击“发送给 AI 审稿”。';
    } catch (e) { error(e.message); $('direct-status').textContent = '文件未导入，原有稿件保留。'; }
    finally { importing = false; render(); }
  });
  $('direct-copy').addEventListener('click', async () => {
    if (!result) return;
    try { await navigator.clipboard.writeText(result.reply); toast('审稿意见已复制'); }
    catch { error('浏览器未允许自动复制，请选中审稿意见后手动复制。'); }
  });
  render();
})();
