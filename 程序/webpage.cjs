'use strict';
const { fetchDocument } = require('./ingest.cjs');
const { hash, now } = require('./store.cjs');
// Direct download and provider Fetch are independent ways to obtain the page.
async function readWebPage(url, ai, signal, direct = fetchDocument) {
  let directError;
  try {
    const doc = await direct(url, { original: true, signal });
    return { title: doc.title, content: doc.text, url: doc.url, archive: doc.archive, method: '本机直接读取' };
  } catch(e) { if(signal?.aborted)throw e; directError = e.message; }
  try {
    const result = await ai.webFetch(url, signal), raw = Buffer.from(result.content, 'utf8');
    return { ...result, url, method: 'DeepSeek Fetch', archive: { capturedAt: now(), originalURL: url, finalURL: url,
      method: 'DeepSeek Fetch', name: '接口提取正文.md', contentType: 'text/markdown', raw: raw.toString('base64'), sha256: hash(raw),
      textHash: hash(result.content), note: '保存的是接口提取的Markdown正文，不是原始HTML；本机直接读取未成功。' } };
  } catch(e) {
    throw new Error(`本机读取未成功：${String(directError).slice(0,160)}；联网读取未成功：${String(e.message).slice(0,200)}。可导入文件或粘贴正文。`);
  }
}
module.exports = { readWebPage };
