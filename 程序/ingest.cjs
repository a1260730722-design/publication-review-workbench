'use strict';
const dns = require('node:dns/promises');
const net = require('node:net');
const path = require('node:path');
const mammoth = require('mammoth');
const cheerio = require('cheerio');
const { safeURL, hash, now } = require('./store.cjs');
const MAX_BYTES = 12 * 1024 * 1024;
const clean = v => String(v).replace(/\r\n?/g, '\n').replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
function zipGuard(buf) {
  // 检查中央目录展开体积，避免Word压缩炸弹进入解析器。
  const min = Math.max(0, buf.length - 65557); let end = -1;
  for (let p = buf.length - 22; p >= min; p--) if (buf.readUInt32LE(p) === 0x06054b50) { end = p; break; }
  if (end < 0) throw new Error('Word文件格式损坏');
  const count = buf.readUInt16LE(end + 10); let pos = buf.readUInt32LE(end + 16), size = 0;
  if (count > 3000) throw new Error('Word内部文件过多');
  for (let i = 0; i < count; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('Word文件目录损坏');
    size += buf.readUInt32LE(pos + 24);
    if (size > 40 * 1024 * 1024) throw new Error('Word展开后过大');
    pos += 46 + buf.readUInt16LE(pos + 28) + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
  }
}
async function parseFile(name, buf) {
  if (!Buffer.isBuffer(buf) || buf.length > MAX_BYTES) throw new Error('文件最大12MB');
  const ext = path.extname(name).toLowerCase(); let body;
  if (['.txt', '.md'].includes(ext)) {
    const utf = new TextDecoder('utf-8', { fatal: true });
    try { body = utf.decode(buf); } catch { body = new TextDecoder('gb18030').decode(buf); }
  } else if (ext === '.docx') {
    zipGuard(buf);
    body = (await mammoth.extractRawText({ buffer: buf })).value;
  } else if (ext === '.pdf') {
    if (!buf.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new Error('这不是有效的PDF文件');
    const { PDFParse } = require('pdf-parse');
    const pdfAssets = path.dirname(require.resolve('pdfjs-dist/package.json'));
    const parser = new PDFParse({ data: new Uint8Array(buf), isEvalSupported: false, useSystemFonts: false,
      cMapUrl: path.join(pdfAssets, 'cmaps').replace(/\\/g, '/') + '/', cMapPacked: true,
      standardFontDataUrl: path.join(pdfAssets, 'standard_fonts').replace(/\\/g, '/') + '/', useWorkerFetch: false });
    try {
      const info = await parser.getInfo();
      if (info.total > 300) throw new Error('PDF超过300页，请分批导入');
      body = (await parser.getText()).text;
      body = body.replace(/^-- \d+ of \d+ --\s*$/gm, '');
    } finally { await parser.destroy(); }
  } else throw new Error('支持TXT、MD、DOCX和文字型PDF；旧版DOC请另存为DOCX');
  body = clean(body);
  if (body.length < 3) throw new Error('未提取到正文。扫描PDF和图片请先识别文字后导入');
  if (body.length > 500000) throw new Error('正文超过50万字，请拆分资料');
  return { title: path.basename(name, ext).slice(0, 200), text: body, publisher: '', url: '', published: '', note: '文件提取文字；请核对段落、表格及版本后确认收录。', status: 'pending' };
}
function publicIP(ip) {
  if (net.isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127));
  }
  return net.isIP(ip) === 6 && !/^(::|fc|fd|fe[89ab]|ff)/i.test(ip) && !ip.startsWith('::ffff:');
}
async function publicURL(value) {
  const u = new URL(safeURL(value));
  if (!['', '80', '443'].includes(u.port)) throw new Error('资料链接只支持标准网站端口');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const ips = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!ips.length || ips.some(x => !publicIP(x.address))) throw new Error('资料链接不能指向本机或内网地址');
  return u;
}
async function limitedBody(response, limit = MAX_BYTES) {
  if (+response.headers.get('content-length') > limit) throw new Error('下载内容超过体积上限');
  const reader = response.body.getReader(), chunks = []; let size = 0;
  try { while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > limit) throw new Error('下载内容超过体积上限'); chunks.push(Buffer.from(value)); } }
  finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks);
}
function parseHTML(buffer, contentType = '', pageUrl = '') {
  const head = buffer.subarray(0, 3000).toString('latin1');
  const charset = (contentType.match(/charset\s*=\s*["']?([\w-]+)/i) || head.match(/charset\s*=\s*["']?([\w-]+)/i))?.[1] || 'utf-8';
  let html; try { html = new TextDecoder(charset).decode(buffer); } catch { html = buffer.toString('utf8'); }
  const $ = cheerio.load(html);
  const isWechat = /(^|\.)mp\.weixin\.qq\.com$/i.test((() => { try { return new URL(pageUrl).hostname; } catch { return ''; } })()) || $('#js_content').length > 0;
  const rawBodyText = $('body').text();
  if (isWechat && !$('#js_content').text().trim() && /(环境异常|完成验证|去验证|当前环境异常|访问过于频繁)/.test(rawBodyText)) {
    throw new Error('微信公众号触发了访问验证，请直接在浏览器打开该推文后点击收藏夹「✦ 送去宣传部审校」一键导入');
  }
  $('script,style,nav,footer,header,noscript,iframe,form,svg').remove();
  if (isWechat) {
    const content = $('#js_content').first();
    content.find('.qr_code_pc,.reward_area,.like_area,.js_ad_link,.mp_profile_iframe_wrp,.appmsg_card_context,.rich_media_tool').remove();
    content.find('br').replaceWith('\n');
    content.find('p,section,div,li,h1,h2,h3,h4,tr,blockquote').each((i, el) => $(el).append('\n'));
    const title = clean($('#activity-name').first().text() || $('meta[property="og:title"]').attr('content') || $('title').text()).slice(0, 200);
    const publisher = clean($('#js_name').first().text() || $('.profile_nickname').first().text()).slice(0, 120);
    const body = clean(content.text());
    if (body.length >= 20) return { title, publisher, text: body };
  }
  const selectors = ['#js_content', '#UCAP-CONTENT', '#zoom', '#content_area', '#fontzoom', '#articleContent', '.TRS_Editor', '.article-content', '.article_content', '.content-article', '.article_detail', '.con_article', '.content_box', 'article', 'main'];
  let root;
  for (const sel of selectors) { const found = $(sel).first(), size=found.text().trim().length; if (size > 150 && (sel!=='main'||size>=$('body').text().trim().length*.45)) { root = found; break; } }
  if (!root) root = $('body');
  root.find('br').replaceWith('\n');
  root.find('p,div,li,h1,h2,h3,tr').each((i, el) => $(el).append('\n'));
  return { title: clean($('h1').first().text() || $('title').text()).slice(0, 200), publisher: '', text: clean(root.text()) };
}
async function fetchDocument(value, options = {}) {
  let u = await publicURL(value), response;
  for (let i = 0; i < 5; i++) {
    response = await fetch(u, { redirect: 'manual', signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000), headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'zh-CN,zh;q=0.9' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = response.headers.get('location'); await response.body?.cancel();
      if (!next || i === 4) throw new Error('网站跳转次数过多');
      u = await publicURL(new URL(next, u).href); continue;
    }
    break;
  }
  if (!response.ok) throw new Error(`网站返回${response.status}；可下载文件或用收藏夹一键送审导入`);
  const buf = await limitedBody(response), type = response.headers.get('content-type') || '';
  let doc;
  if (type.includes('pdf') || u.pathname.endsWith('.pdf')) doc = await parseFile('网页资料.pdf', buf);
  else if (u.pathname.endsWith('.docx') || type.includes('wordprocessingml')) doc = await parseFile('网页资料.docx', buf);
  else if (type.includes('html') || !type) doc = parseHTML(buf, type, u.href);
  else if (type.includes('text/plain')) doc = await parseFile('网页资料.txt', buf);
  else throw new Error('该链接不是可提取正文的网页或文件');
  if (!doc.text || doc.text.length < 40 || doc.text.length > 500000) throw new Error('网页正文未能可靠提取，请用收藏夹一键送审或复制正文后导入');
  const name = type.includes('pdf') || u.pathname.endsWith('.pdf') ? '网页原件.pdf' : u.pathname.endsWith('.docx') ? '网页原件.docx' : type.includes('html') || !type ? '网页原件.html' : '网页原件.txt';
  const archive = options.original ? {capturedAt:now(), originalURL:value, finalURL:u.href, method:'本机直接读取',name,contentType:type.slice(0,200),raw:buf.toString('base64'),sha256:hash(buf),textHash:hash(doc.text),note:'保留下载所得原始文件；网页外链图片及附件未自动下载，离线阅读以保存的正文为准。'} : undefined;
  return { ...doc, ...(archive?{archive}:{}), title: doc.title || u.hostname, url: u.href, publisher: doc.publisher || '', published: '', note: '网页自动提取；需人工核对来源、正文完整性和版本。链接可访问不代表规范仍然有效。', status: 'pending' };
}
module.exports = { parseFile, fetchDocument, parseHTML, publicIP, publicURL, limitedBody, clean };
