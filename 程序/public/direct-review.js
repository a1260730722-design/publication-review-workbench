'use strict';
(() => {
  const draft = $('direct-draft'), form = $('direct-form'), send = $('direct-send'), importer = $('direct-import'), fileInput = $('direct-file');
  let sending = false, importing = false, result = null;
  function error(message = '') { $('direct-error').textContent = message; $('direct-error').classList.toggle('hidden', !message); }
  function render() {
    const overLimit = draft.value.length > 50000;
    $('direct-count').textContent = `${draft.value.length.toLocaleString()} / 50,000 字`;
    draft.disabled = sending || importing; send.disabled = sending || importing || overLimit; importer.disabled = sending || importing;
    form.setAttribute('aria-busy', String(sending || importing));
    send.textContent = sending ? 'AI 正在审稿…' : '发送给 AI 审稿 →';
    $('direct-copy').disabled = !result;
    const changed = result && result.draft !== draft.value;
    const warnings = [];
    if (overLimit) warnings.push('稿件超过50,000字，请缩短后发送；当前文字仍保留。');
    if (changed) warnings.push('稿件已改动，下方保留的是上一次的意见，请重新发送审稿。');
    if (result?.truncated) warnings.push('本次回答达到输出上限，下方仅为已收到的部分意见，尚未完成。可提高设置中的输出上限，或缩短稿件后重新发送。');
    $('direct-warning').textContent = warnings.join('\n'); $('direct-warning').classList.toggle('hidden', !warnings.length);
    $('direct-response').textContent = result?.reply || 'AI 将逐条给出原句、建议改法和理由，供你核对。';
    $('direct-response').classList.toggle('has-result', !!result);
    $('direct-meta').textContent = result ? `${result.model} · ${result.saved}${result.usage?.total_tokens ? ` · ${result.usage.total_tokens.toLocaleString()} tokens` : ''}` : '';
    $('direct-meta').classList.toggle('hidden', !result);
  }
  draft.addEventListener('input', () => { error(); render(); });
  form.addEventListener('submit', async e => {
    e.preventDefault(); if (sending || importing) return;
    const text = draft.value;
    if (!text.trim()) { error('请先放入稿件。'); draft.focus(); return; }
    if (text.length > 50000) { error('稿件不能超过50,000字。'); return; }
    if (!model?.ai?.hasKey) { navigate('settings'); toast('请先填写并保存 DeepSeek API 密钥，再到AI全文审稿发送稿件'); return; }
    sending = true; error(); $('direct-status').textContent = '正在等待 DeepSeek 返回意见，请稍候；可以切换页面，返回后继续查看。'; render();
    try {
      const data = await api('/api/ai/direct-review', { text });
      result = { ...data, draft: text, saved: new Date().toLocaleString('zh-CN') };
      $('direct-status').textContent = data.truncated ? '已收到部分意见，请查看下方提示。' : '审稿意见已返回，请逐条核对。';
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
