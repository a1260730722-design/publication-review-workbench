'use strict';
/* VS Code 主题独占的纯视觉增强：底部状态栏。切换到明亮 / 暗夜时整体退场。 */
(() => {
  const THEME = 'vscode';
  let bar = null;

  function ensure() {
    const active = document.documentElement.dataset.theme === THEME;
    if (!active) {
      if (bar) { bar.remove(); bar = null; }
      return;
    }
    if (!document.body) return;
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'vsc-statusbar';
      bar.setAttribute('aria-hidden', 'true');
      bar.innerHTML = '<span class="vsc-sb-left"><span class="vsc-sb-brand">⌘ VS Code</span><span class="vsc-sb-sep"></span><span class="vsc-sb-page"></span></span><span class="vsc-sb-right"><span>UTF-8</span><span>LF</span><span>宣传部审校工作台</span></span>';
      document.body.appendChild(bar);
    }
    const page = document.getElementById('breadcrumb');
    const target = bar.querySelector('.vsc-sb-page');
    if (page && target) {
      const text = page.textContent.trim();
      if (target.textContent !== text) target.textContent = text;
    }
  }

  function init() {
    ensure();
    new MutationObserver(ensure).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const crumb = document.getElementById('breadcrumb');
    if (crumb) new MutationObserver(ensure).observe(crumb, { childList: true, characterData: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
