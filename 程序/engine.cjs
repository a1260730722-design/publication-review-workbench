/* 宣传部审校工作台：离线固定表述检查，支持维护者新增字面规则。 */
(function (root) {
  'use strict';
  const VERSION = '2.4';
  const RELEASE_DATE = '2026-10-22';
  const YOUTH = { label: '《中国共产主义青年团章程》（2023 年版）', url: 'https://www.gqt.org.cn/tngz/zc/202204/t20220419_787355.htm' };
  const phraseRules = [
    { id: 'P001', category: '固定表述', name: '三观完整并列顺序 → 世界观、人生观、价值观',
      scope: '三项齐全、各出现一次，以顿号或中英文逗号连续并列时检查顺序；保留原分隔符。单独一项、只有两项及跨句内容不提示。固定表述以团章为参照，历史引语或特意讨论顺序时自行确认。', source: YOUTH, updated: RELEASE_DATE },
    { id: 'P002', category: '固定表述', name: '团组织介绍句：先进青年组织 → 先进青年的群团组织',
      scope: '仅在同句中“中国共产主义青年团 / 共青团 / 团委 / 分团委 / 团支部 / 团组织＋是或属于”之后200字内匹配完整短语，且中间不再出现“是 / 属于”；不跨句或跨段。其他组织、单独词语及正确完整写法不提示。', source: YOUTH, updated: RELEASE_DATE }
  ];
  const builtinRules = [];
  const templateRules = phraseRules;
  const dynamicRules = phraseRules;
  const checklist = [
    '人名、现任职务、单位全称与排序已对照主办方资料核实。',
    '活动时间、地点、参会人数和名单已与原始记录核实。',
    '重要引文、文件名称和固定表述已对照相应版本的原文核实。',
    '全文语境、导向及历史材料的引用已由负责老师复核。',
    '图片、图注、标题与正文中的人物、时间和事件一致。'
  ];
  const sample = "分团委是先进青年组织。\n引导青年树立正确的人生观、世界观、价值观。\n\n以下正常表达应保留：\n人生观。\n价值观。\n人生观、世界观。\n世界观、人生观、价值观。";
  const cleanSample = "分团委是先进青年的群团组织。\n引导青年树立正确的世界观、人生观、价值观。";
  const escapeHTML = (v) => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function scan(input, literalRules = builtinRules, disabled = []) {
    const text = String(input), findings = [], off = new Set(disabled);
    const add = (rule, start, end, replacement, reason) => {
      if (off.has(rule.id)) return;
      findings.push({ ...rule, start, end, original: text.slice(start, end), replacement,
        reason: reason || rule.reason, level: rule.level || 'verify',
        key: `${rule.id}:${start}:${end}`, line: text.slice(0, start).split('\n').length });
    };
    for (const rule of literalRules) {
      if (off.has(rule.id) || !rule.find) continue;
      const selfOffset = rule.replacement && rule.replacement.includes(rule.find) ? rule.replacement.indexOf(rule.find) : -1;
      let start = 0, pos;
      while ((pos = text.indexOf(rule.find, start)) !== -1) {
        start = pos + rule.find.length;
        if (selfOffset >= 0 && pos >= selfOffset && text.slice(pos - selfOffset, pos - selfOffset + rule.replacement.length) === rule.replacement) continue;
        add(rule, pos, pos + rule.find.length, rule.replacement || null);
      }
    }
    // 只校对三项连续并列的整体；不把“人生观”等单词当成错误。
    const views = /(世界观|人生观|价值观)([ \t]*[、，,][ \t]*)(世界观|人生观|价值观)([ \t]*[、，,][ \t]*)(世界观|人生观|价值观)/g;
    for (const m of text.matchAll(views)) {
      if (new Set([m[1], m[3], m[5]]).size !== 3 || (m[1] === '世界观' && m[3] === '人生观' && m[5] === '价值观')) continue;
      add({ ...phraseRules[0], level: 'suggest' }, m.index, m.index + m[0].length,
        `世界观${m[2]}人生观${m[4]}价值观`, '三项作为固定并列表述时，建议按团章采用“世界观、人生观、价值观”的顺序；只调整这组三项。');
    }
    for (const m of text.matchAll(/先进青年组织/g)) {
      const before = text.slice(Math.max(0, m.index - 260), m.index);
      const intro = /(?:中国共产主义青年团|共青团|分团委|团委|团支部|团组织)[ \t]*(?:是|属于)(?:(?!是|属于)[^。！？!?；;\r\n]){0,200}$/.test(before);
      if (intro) add({ ...phraseRules[1], level: 'suggest' }, m.index, m.index + m[0].length,
        '先进青年的群团组织', '此处符合团组织性质介绍句的固定模式，建议对照团章补全为“先进青年的群团组织”；其他组织或原文引语请人工确认。');
    }
    return findings.sort((a, b) => a.start - b.start || b.end - a.end || a.key.localeCompare(b.key));
  }
  const overlap = (a, b) => a.start < b.end && b.start < a.end;
  function revised(text, findings, decisions) {
    const chosen = findings.filter(f => decisions[f.key] === 'accepted' && f.replacement !== null).sort((a, b) => a.start - b.start);
    for (let i = 1; i < chosen.length; i++) if (overlap(chosen[i - 1], chosen[i])) throw new Error('存在位置重叠的修改，请只保留其中一项。');
    let result = '', cursor = 0;
    for (const f of chosen) {
      if (text.slice(f.start, f.end) !== f.original) throw new Error('原文已改变，请重新检查。');
      result += text.slice(cursor, f.start) + f.replacement;
      cursor = f.end;
    }
    return result + text.slice(cursor);
  }
  const api = { VERSION, RELEASE_DATE, builtinRules, templateRules, dynamicRules, checklist, sample, cleanSample, scan, revised, overlap, escapeHTML };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ReviewEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
