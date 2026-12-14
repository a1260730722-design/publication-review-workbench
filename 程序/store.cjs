'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const engine = require('./engine.cjs');
const now = () => new Date().toISOString();
const hash = v => createHash('sha256').update(v).digest('hex');
const TABLES = ['documents', 'rules', 'reviews', 'settings', 'jobs', 'candidates', 'maintenance'];
function text(v, max, label, required = false) {
  if (typeof v !== 'string' || v.length > max || (required && !v.trim())) throw new Error(`${label}不能为空或超过${max}字`);
  return v.trim();
}
function safeURL(v) {
  if (!v) return '';
  const u = new URL(text(v, 2048, '链接'));
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('链接只支持无账号密码的HTTP/HTTPS网址');
  return u.href;
}
function archiveInput(a) {
  if (!a) return undefined;
  if(typeof a.raw !== 'string' || a.raw.length > 16*1024*1024 || !/^[A-Za-z0-9+/]*={0,2}$/.test(a.raw))throw new Error('网页原件无效或超过12MB');
  const raw=Buffer.from(a.raw,'base64');if(raw.length>12*1024*1024||hash(raw)!==a.sha256)throw new Error('网页原件校验失败');
  return {raw:a.raw,sha256:a.sha256,textHash:text(a.textHash||'',64,'存档正文校验'),capturedAt:text(a.capturedAt||'',40,'抓取时间'),
    originalURL:safeURL(a.originalURL),finalURL:safeURL(a.finalURL),method:text(a.method||'',60,'读取方式'),name:text(a.name||'网页原件.txt',80,'原件名'),contentType:text(a.contentType||'',200,'原件类型'),note:text(a.note||'',500,'存档说明')};
}
function documentSummary({text:body,archive,...d}){return {...d,length:body.length,...(archive?{archive:(({raw,...a})=>a)(archive)}:{})};}
function documentInput(v) {
  return { id: typeof v.id === 'string' && /^[\w-]{1,80}$/.test(v.id) ? v.id : randomUUID(),
    title: text(v.title, 200, '资料标题', true), publisher: text(v.publisher || '', 100, '发布单位'),
    url: safeURL(v.url), published: text(v.published || '', 40, '发布日期'),
    text: text(v.text, 500000, '资料正文', true), status: ['pending', 'approved', 'disabled'].includes(v.status) ? v.status : 'pending',
    note: text(v.note || '', 1000, '资料说明'), ...(v.archive?{archive:archiveInput(v.archive)}:{}), updated: now() };
}
class Store {
  constructor(dir, seed = true) {
    fs.mkdirSync(dir, { recursive: true });
    this.dir = dir;
    this.db = new DatabaseSync(path.join(dir, '审校资料.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
    for (const t of TABLES) this.db.exec(`CREATE TABLE IF NOT EXISTS ${t}(id TEXT PRIMARY KEY, payload TEXT NOT NULL)`);
    if (seed && !this.get('settings', 'initialized')) {
      const file = path.join(__dirname, 'seed-sources.json');
      if (fs.existsSync(file)) for (const d of JSON.parse(fs.readFileSync(file, 'utf8'))) this.saveDocument({ ...d, status: d.status === 'approved' ? 'approved' : 'pending' });
      const rulesFile = path.join(__dirname, 'seed-rules.json');
      if (fs.existsSync(rulesFile)) for (const r of JSON.parse(fs.readFileSync(rulesFile, 'utf8'))) this.saveRule(r);
      this.put('settings', 'initialized', true);
      this.put('settings', 'seedRuleSync', 'common-errors-20261214');
    } else if (seed && this.get('settings', 'seedRuleSync') !== 'common-errors-20261214') {
      const rulesFile = path.join(__dirname, 'seed-rules.json');
      if (fs.existsSync(rulesFile)) {
        const rules = JSON.parse(fs.readFileSync(rulesFile, 'utf8'));
        for (const r of rules) {
          if (!r.id || this.get('rules', r.id)) continue;
          if (r.sourceId && !this.get('documents', r.sourceId)) continue;
          if ((r.citations || []).some(c => c.sourceId && !this.get('documents', c.sourceId))) continue;
          this.saveRule(r);
        }
      }
      this.put('settings', 'seedRuleSync', 'common-errors-20261214');
    }
    const orphaned = this.list('candidates').filter(c => c.status === 'approved' && c.ruleId && !this.get('rules', c.ruleId));
    if (orphaned.length) this.transaction(() => {
      for (const c of orphaned) this.reopenCandidate(c);
      this.audit('恢复待审候选', { note: `关联规则已删除，${orphaned.length}条候选恢复待审；原审批记录保留。` });
    });
  }
  table(t) { if (!TABLES.includes(t)) throw new Error('未知数据表'); return t; }
  get(t, id) { const r = this.db.prepare(`SELECT payload FROM ${this.table(t)} WHERE id=?`).get(id); return r ? JSON.parse(r.payload) : null; }
  list(t) { return this.db.prepare(`SELECT payload FROM ${this.table(t)} ORDER BY rowid DESC`).all().map(r => JSON.parse(r.payload)); }
  put(t, id, value) { this.db.prepare(`INSERT INTO ${this.table(t)}(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload`).run(id, JSON.stringify(value)); return value; }
  remove(t, id) { this.db.prepare(`DELETE FROM ${this.table(t)} WHERE id=?`).run(id); }
  transaction(fn) { this.db.exec('BEGIN IMMEDIATE'); try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; } }
  actor() { return this.get('settings', 'maintainer') || ''; }
  setActor(value) { const actor = text(value, 60, '维护者姓名', true); this.put('settings', 'maintainer', actor); return { actor }; }
  audit(action, data = {}) {
    const actor = text(data.actor || this.actor() || '未署名维护者', 60, '维护者姓名', true);
    // 记录库内容和决定，不记录接口配置、密钥或稿件。
    const brief = v => {
      if (v == null) return null;
      if (Array.isArray(v)) return v.slice(0, 100).map(brief);
      if (typeof v !== 'object') return String(v).slice(0, 2000);
      const out = {};
      for (const k of ['id','title','publisher','url','published','status','kind','find','replacement','scope','reason','sourceId','evidence','citations','disabled','documents','rules','updatedDocuments','updatedRules','skipped']) if (k in v) out[k] = typeof v[k] === 'string' ? v[k].slice(0, 2000) : v[k];
      if (typeof v.text === 'string') { out.textHash = hash(v.text); out.textLength = v.text.length; }
      return out;
    };
    const id = randomUUID();
    return this.put('maintenance', id, { id, time: now(), actor, action: text(action, 100, '操作', true),
      note: text(data.note || '', 2000, '维护说明'), before: brief(data.before), after: brief(data.after),
      sourceUrl: safeURL(data.sourceUrl || ''), candidateId: text(data.candidateId || '', 80, '候选编号') });
  }
  saveDocument(input) {
    const d = documentInput(input), old = this.get('documents', d.id);
    if(old?.archive && !d.archive)d.archive=old.archive;
    if(!input.id && d.archive && this.list('documents').some(x=>x.url===d.url&&x.hash===hash(d.text)))throw new Error('资料库中已有相同网页和正文，请打开已有资料继续维护');
    if (!old && this.list('documents').length >= 300) throw new Error('资料库最多收录300份资料，请先清理过期资料');
    d.hash = hash(d.text);
    return this.transaction(() => {
      // 正文更新后，原来引用该资料的自定义规则需重新审定。
      if (old && old.hash !== d.hash) for (const r of this.list('rules').filter(r => r.sourceId === d.id || r.citations?.some(c => c.sourceId === d.id))) this.put('rules', r.id, { ...r, status: 'pending', updated: now() });
      this.put('documents', d.id, d);
      this.audit(old ? '修改资料' : '添加资料', { before: old, after: d, sourceUrl: d.url });
      return d;
    });
  }
  deleteDocument(id) {
    return this.transaction(() => {
      const old = this.get('documents', id);
      for (const r of this.list('rules').filter(r => r.sourceId === id || r.citations?.some(c => c.sourceId === id))) this.put('rules', r.id, { ...r, status: 'pending', sourceId: r.sourceId === id ? '' : r.sourceId, evidence: r.sourceId === id ? '' : r.evidence, citations: (r.citations || []).filter(c => c.sourceId !== id), updated: now() });
      this.remove('documents', id);
      if (old) this.audit('删除资料', { before: old, sourceUrl: old.url });
    });
  }
  ruleInput(v) {
    const id = typeof v.id === 'string' && /^C_[\w-]{1,76}$/.test(v.id) ? v.id : 'C_' + randomUUID();
    const sourceId = text(v.sourceId || '', 80, '资料编号');
    const source = sourceId ? this.get('documents', sourceId) : null;
    if (sourceId && !source) throw new Error('关联资料不存在');
    const evidence = text(v.evidence || '', 2000, '依据原文');
    if (source && (!evidence || !source.text.includes(evidence))) throw new Error('依据原文必须能在关联资料中逐字找到');
    const previous = this.get('rules', id);
    const inputCites = v.citations === undefined ? (previous?.sourceId === sourceId ? (previous.citations || []).filter(c => c.sourceId !== sourceId || c.evidence !== previous.evidence) : []) : v.citations;
    if (!Array.isArray(inputCites) || inputCites.length > 3) throw new Error('每条规则最多保留3份依据');
    const citations = sourceId ? [{ sourceId, evidence }] : [];
    for (const c of inputCites) {
      const cid = text(c.sourceId, 80, '引用资料编号', true), quote = text(c.evidence, 2000, '引用原文', true), doc = this.get('documents', cid);
      if (!doc || !doc.text.includes(quote)) throw new Error('附加依据必须能在对应资料中逐字找到');
      if (!citations.some(x => x.sourceId === cid && x.evidence === quote)) citations.push({ sourceId: cid, evidence: quote });
    }
    if (citations.length > 3) throw new Error('每条规则最多保留3份依据');
    const find = text(v.find, 120, '待查文字', true);
    const replacement = v.replacement === null || v.replacement === '' ? null : text(v.replacement, 200, '建议文字', true);
    if (replacement === find) throw new Error('待查文字和建议文字不能相同');
    const kind = v.kind === undefined ? 'literal' : text(v.kind, 20, '规则类型', true);
    if (!['literal', 'ai'].includes(kind)) throw new Error('规则类型只支持离线文字规则或AI语境规则');
    if (kind === 'ai') text(v.scope, 1000, 'AI规则适用条件', true);
    return { id, kind, concrete: kind === 'literal' || (v.concrete ?? previous?.concrete) === true, find, replacement, level: replacement === null ? 'verify' : 'suggest',
      category: text(v.category || '自定义规则', 40, '分类'), reason: text(v.reason || '请结合语境核对本条规则。', 1000, '说明'),
      scope: text(v.scope || '由维护者审定的本单位规则；引语、专名等需人工核实。', 1000, '适用范围'),
      status: ['pending', 'approved'].includes(v.status) ? v.status : 'pending',
      sourceId, evidence, citations, source: source ? { label: source.title, url: source.url } : { label: '维护者制定的本单位规则', url: '' }, updated: now() };
  }
  saveRule(input) {
    const r = this.ruleInput(input);
    if (!this.get('rules', r.id) && this.list('rules').length >= 500) throw new Error('自定义规则最多500条');
    const old = this.get('rules', r.id);
    this.put('rules', r.id, r);
    this.audit(old ? '修改规则' : '添加规则', { before: old, after: r, sourceUrl: r.source.url });
    return r;
  }
  reopenCandidate(c) {
    return this.put('candidates', c.id, { ...c, status: 'pending', ruleId: null, previousRuleId: c.ruleId,
      approvalHistory: [...(c.approvalHistory || []), { ruleId: c.ruleId, reviewer: c.reviewer || '', note: c.note || '', updated: c.updated }].slice(-20),
      reviewer: '', note: '', reopenedReason: '原入库规则已删除，请重新核对并审核。', updated: now() });
  }
  deleteRule(id) {
    return this.transaction(() => {
      const old = this.get('rules', id);
      if (!old) return { reopened: 0 };
      this.remove('rules', id);
      const related = this.list('candidates').filter(c => c.status === 'approved' && c.ruleId === id);
      for (const c of related) this.reopenCandidate(c);
      this.audit('删除规则', { before: old, sourceUrl: old.source?.url || '', note: `${related.length}条关联候选已恢复待审，原审批记录保留。` });
      return { reopened: related.length };
    });
  }
  toggleRule(id, disabled) {
    if (!this.allRules().some(r => r.id === id)) throw new Error('规则不存在');
    const values = new Set(this.disabled()); disabled ? values.add(id) : values.delete(id);
    this.put('settings', 'disabled', [...values]); this.audit(disabled ? '停用规则' : '启用规则', { after: { id, disabled: !!disabled } });
    return { ok: true };
  }
  disabled() { return this.get('settings', 'disabled') || []; }
  allRules() { return [...engine.builtinRules, ...engine.dynamicRules, ...this.list('rules')]; }
  sourcesActive(r) { return (!r.sourceId || this.get('documents', r.sourceId)?.status === 'approved') && (r.citations || []).every(c => this.get('documents', c.sourceId)?.status === 'approved'); }
  activeRules() {
    return [...engine.builtinRules, ...this.list('rules').filter(r => r.kind !== 'ai' && r.status === 'approved' && this.sourcesActive(r))];
  }
  aiRules() { return this.list('rules').filter(r => r.kind === 'ai' && r.status === 'approved' && !this.disabled().includes(r.id) && this.sourcesActive(r)); }
  scan(value) {
    text(value, 50000, '稿件', true);
    return engine.scan(value, this.activeRules(), this.disabled());
  }
  exportPack() {
    return { format: 'campus-review-library', version: 3, exported: now(),
      documents: this.list('documents'), rules: this.list('rules'), disabled: this.disabled(), maintenance: this.list('maintenance').slice(0, 2000) };
  }
  validatePack(pack) {
    if (!pack || pack.format !== 'campus-review-library' || ![1,2,3].includes(pack.version) || !Array.isArray(pack.documents) || !Array.isArray(pack.rules) || pack.documents.length > 300 || pack.rules.length > 500 || !Array.isArray(pack.disabled)) throw new Error('资料包格式或版本不受支持');
    const docs = pack.documents.map(documentInput), ids = new Set();
    for (const d of docs) { if (ids.has(d.id)) throw new Error('资料包存在重复编号'); ids.add(d.id); }
    for (const r of pack.rules) {
      if (!r || typeof r.id !== 'string' || !/^C_[\w-]{1,76}$/.test(r.id)) throw new Error('规则编号无效');
      text(r.find, 120, '待查文字', true);
      if (r.kind !== undefined && !['literal','ai'].includes(r.kind)) throw new Error('资料包规则类型无效');
      if (r.replacement !== null) text(r.replacement, 200, '建议文字', true);
      if (r.sourceId && !ids.has(r.sourceId) && !this.get('documents', r.sourceId)) throw new Error('规则关联的资料缺失');
      if (r.citations !== undefined && (!Array.isArray(r.citations) || r.citations.length > 3)) throw new Error('规则引用格式无效');
      for (const c of r.citations || []) if (!c || !ids.has(c.sourceId) && !this.get('documents', c.sourceId)) throw new Error('附加引用资料缺失');
    }
    const ruleIds = new Set();
    for (const r of pack.rules) { if (ruleIds.has(r.id)) throw new Error('规则包存在重复编号'); ruleIds.add(r.id); }
    if (pack.disabled.some(x => typeof x !== 'string' || x.length > 80)) throw new Error('启停配置无效');
    return docs;
  }
  importPack(pack, apply = false) {
    const docs = this.validatePack(pack);
    const addDocs = docs.filter(d => !this.get('documents', d.id)), addRules = pack.rules.filter(r => !this.get('rules', r.id));
    const sameDoc = (a, b) => ['title', 'publisher', 'url', 'published', 'text', 'note'].every(k => (a[k] || '') === (b[k] || '')) && (!b.archive || (a.archive?.sha256||'') === b.archive.sha256);
    const sameRule = (a, b) => ['find', 'replacement', 'reason', 'scope', 'sourceId', 'evidence', 'category'].every(k => (a[k] ?? '') === (b[k] ?? '')) && (a.kind || 'literal') === (b.kind || 'literal') && ((a.kind || 'literal')==='literal'||a.concrete===true)===((b.kind || 'literal')==='literal'||b.concrete===true) && JSON.stringify(a.citations || []) === JSON.stringify(b.citations || []);
    const changedDocs = docs.filter(d => { const old = this.get('documents', d.id); return old && !sameDoc(old, d); });
    const changedRules = pack.rules.filter(r => { const old = this.get('rules', r.id); return old && !sameRule(old, r); });
    if (this.list('documents').length + addDocs.length > 300 || this.list('rules').length + addRules.length > 500) throw new Error('导入后超过资料或规则数量上限');
    const result = { documents: addDocs.length, rules: addRules.length, updatedDocuments: changedDocs.length, updatedRules: changedRules.length, skipped: docs.length + pack.rules.length - addDocs.length - addRules.length - changedDocs.length - changedRules.length };
    // 导入前保留可恢复的资料包，不包含稿件和密钥。
    if (apply && (changedDocs.length || changedRules.length)) {
      const backup = path.join(this.dir, '资料包备份'); fs.mkdirSync(backup, { recursive: true });
      fs.writeFileSync(path.join(backup, `导入前_${Date.now()}.json`), JSON.stringify(this.exportPack(), null, 2), 'utf8');
    }
    if (apply) this.transaction(() => {
      // 用户在预览中确认后才更新同编号的变更；新内容和更新内容一律待审。
      for (const d of [...addDocs, ...changedDocs]) {
        if(!d.archive&&this.get('documents',d.id)?.archive)d.archive=this.get('documents',d.id).archive;
        for (const r of this.list('rules').filter(r => r.sourceId === d.id || r.citations?.some(c => c.sourceId === d.id))) this.put('rules', r.id, { ...r, status: 'pending' });
        this.put('documents', d.id, { ...d, hash: hash(d.text), status: 'pending' });
      }
      for (const r of [...addRules, ...changedRules]) this.put('rules', r.id, this.ruleInput({ ...r, status: 'pending' }));
      // 外来记录标为导入记录，不能冒充本机已发生的审核。
      if (pack.version >= 2 && Array.isArray(pack.maintenance)) for (const log of pack.maintenance.slice(0, 2000)) {
        if (!log || typeof log.id !== 'string' || !/^[\w-]{1,80}$/.test(log.id) || this.get('maintenance', log.id)) continue;
        const imported = this.audit('导入记录：' + String(log.action || '').replace(/^导入记录：/, '').slice(0, 80), { actor: String(log.actor || '未署名').slice(0, 60), note: String(log.note || '').slice(0, 2000), before: log.before, after: log.after, sourceUrl: typeof log.sourceUrl === 'string' ? log.sourceUrl : '' });
        this.remove('maintenance', imported.id);
        this.put('maintenance', log.id, { ...imported, id: log.id, imported: true, originalTime: String(log.originalTime || log.time || '').slice(0, 40) });
      }
      this.audit('导入资料包', { after: result });
    });
    return result;
  }
  close() { this.db.close(); }
}
module.exports = { Store, text, safeURL, documentInput, documentSummary, archiveInput, hash, now };
