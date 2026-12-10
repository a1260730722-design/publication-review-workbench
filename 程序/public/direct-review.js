'use strict';
(() => {
  const draft = $('direct-draft'), form = $('direct-form'), send = $('direct-send'), importer = $('direct-import'), fileInput = $('direct-file');
  const modeBar = $('direct-mode-bar'), modeDesc = $('direct-mode-desc'), promptText = $('direct-prompt-text');
  const FALLBACK_MODES = {
    general: {
      id: 'general',
      label: '通用新闻稿',
      shortDesc: '检查错敏词、语句通顺与党团表述（原默认模式）',
      placeholder: '在这里粘贴标题和正文。AI会直接阅读稿件，不检索本机资料或规则库。',
      promptPreview: '请你根据规范新闻稿的要求，指出这份新闻稿有什么问题，重点检查是否存在错敏词和不通顺的语句，是否有党团相关的说法上的错误。'
    },
    'college-news': {
      id: 'college-news',
      label: '本院新闻稿规范',
      shortDesc: '按《应用经济学院团委新闻稿写作规范》逐项审校',
      placeholder: '在这里粘贴学院新闻稿（建议包含标题、正文及末尾供稿/拍摄署名），AI 将对照《应用经济学院团委新闻稿写作规范》逐项检查。',
      promptPreview: '依据《应用经济学院团委新闻稿写作规范》审校本篇稿件：重点核查标题“系列名｜活动名称”是否规范、实践部/组织部行文逻辑与导语要素是否完整、是否踩中党团称谓与语言雷区、语句是否通顺无错敏词，以及末尾供稿/拍摄署名与短稿分段格式。'
    },
    'college-doc': {
      id: 'college-doc',
      label: '本院公文规范',
      shortDesc: '按《应用经济学院非红头公文格式规范》审校结构与行文',
      placeholder: '在这里粘贴公文正文（建议包含标题、主送机关、正文、附件说明及落款日期），AI 将对照学院非红头公文格式规范检查。',
      promptPreview: '依据《公文格式 - 应用经济学院 - 非红头》审校本篇公文：重点核查标题与主送机关、结构层次序数（一、/（一）/1.）、附件说明格式与一致性、发文机关署名及成文日期、公文书面语体与错敏词，并在末尾附 Word 排版核对清单。'
    }
  };
  let sending = false, importing = false, result = null, mode = 'general';

  function currentModeInfo() {
    const list = model?.directReviewModes;
    if (Array.isArray(list)) {
      const hit = list.find(m => m.id === mode);
      if (hit) return hit;
    }
    return FALLBACK_MODES[mode] || FALLBACK_MODES.general;
  }

  function error(message = '') { $('direct-error').textContent = message; $('direct-error').classList.toggle('hidden', !message); }

  function renderMode() {
    const info = currentModeInfo();
    if (modeBar) {
      modeBar.querySelectorAll('[data-direct-mode]').forEach(btn => {
        const active = btn.dataset.directMode === mode;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-checked', String(active));
        btn.disabled = sending || importing;
      });
    }
    if (modeDesc) modeDesc.textContent = info.shortDesc || '';
    if (promptText) promptText.textContent = info.promptPreview || '';
    if (info.placeholder) draft.placeholder = info.placeholder;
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
    const warnings = [];
    if (overLimit) warnings.push('稿件超过50,000字，请缩短后发送；当前文字仍保留。');
    if (changed) warnings.push('稿件已改动，下方保留的是上一次的意见，请重新发送审稿。');
    else if (modeChanged) warnings.push('审稿标准已切换，下方保留的是上一次的意见，可重新发送审稿。');
    if (result?.truncated) warnings.push('本次回答达到输出上限，下方仅为已收到的部分意见，尚未完成。可提高设置中的输出上限，或缩短稿件后重新发送。');
    $('direct-warning').textContent = warnings.join('\n'); $('direct-warning').classList.toggle('hidden', !warnings.length);
    $('direct-response').textContent = result?.reply || 'AI 将逐条给出原句、建议改法和理由，供你核对。';
    $('direct-response').classList.toggle('has-result', !!result);
    const modeTag = result?.modeLabel ? `${result.modeLabel} · ` : '';
    $('direct-meta').textContent = result ? `${modeTag}${result.model} · ${result.saved}${result.usage?.total_tokens ? ` · ${result.usage.total_tokens.toLocaleString()} tokens` : ''}` : '';
    $('direct-meta').classList.toggle('hidden', !result);
  }

  function setMode(nextMode) {
    if (sending || importing) return;
    if (!FALLBACK_MODES[nextMode] && !(model?.directReviewModes || []).some(m => m.id === nextMode)) nextMode = 'general';
    mode = nextMode;
    error();
    render();
  }
  window.setDirectReviewMode = setMode;

  if (modeBar) {
    modeBar.addEventListener('click', e => {
      const btn = e.target.closest('[data-direct-mode]');
      if (btn) setMode(btn.dataset.directMode);
    });
  }

  draft.addEventListener('input', () => { error(); render(); });
  form.addEventListener('submit', async e => {
    e.preventDefault(); if (sending || importing) return;
    const text = draft.value;
    if (!text.trim()) { error('请先放入稿件。'); draft.focus(); return; }
    if (text.length > 50000) { error('稿件不能超过50,000字。'); return; }
    if (!model?.ai?.hasKey) { navigate('settings'); toast('请先填写并保存 DeepSeek API 密钥，再到AI全文审稿发送稿件'); return; }
    const info = currentModeInfo();
    sending = true; error(); $('direct-status').textContent = `正在按「${info.label}」等待 DeepSeek 返回意见，请稍候；可以切换页面，返回后继续查看。`; render();
    try {
      const data = await api('/api/ai/direct-review', { text, mode });
      result = { ...data, draft: text, mode: data.mode || mode, modeLabel: data.modeLabel || info.label, saved: new Date().toLocaleString('zh-CN') };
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
