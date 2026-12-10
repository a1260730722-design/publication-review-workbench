'use strict';
// Offsets always cover the saved original exactly, without discarding any part.
function splitText(body, start = 0, end = body.length, target = 2200) {
  const parts = [];
  for (let at = start; at < end;) {
    let next = Math.min(end, at + target);
    if (next < end) {
      const newline = body.lastIndexOf('\n', next);
      if (newline > at + target * .45) next = newline + 1;
      else {
        const segment = body.slice(at, next), breaks = [...segment.matchAll(/[。；！？]\s*/g)];
        const last = breaks.at(-1);
        if (last && last.index > target * .45) next = at + last.index + last[0].length;
      }
    }
    parts.push({ start: at, end: next, status: 'pending' }); at = next;
  }
  return parts;
}
function dividePart(body, part) {
  return splitText(body, part.start, part.end, Math.ceil((part.end - part.start) / 2));
}
function documentProgress(job) {
  const parts = job.parts || [], done = parts.filter(p => p.status === 'done');
  return { completed: done.length, total: parts.length, characters: done.reduce((n,p) => n+p.end-p.start,0), length: job.sources?.[0]?.text.length || 0 };
}
function mergeRepeated(a,b){
  if(a.status!=='pending'||a.kind!==b.kind||a.find!==b.find||a.replacement!==b.replacement)return null;
  const ac=a.citations||[],bc=b.citations||[];
  if(!ac.some(x=>bc.some(y=>x.sourceId===y.sourceId&&(x.evidence.includes(y.evidence)||y.evidence.includes(x.evidence)))))return null;
  const scopes=[...new Set([...(a.scopeVariants||[a.scope]),b.scope])],scope=scopes.join('\n补充适用说明：');
  if(scope.length>1000)return null;
  const citations=[...ac];for(const q of bc)if(!citations.some(x=>x.sourceId===q.sourceId&&x.evidence===q.evidence))citations.push(q);
  if(citations.length>3)return null;
  return{...a,scope,scopeVariants:scopes,citations,mergedCount:(a.mergedCount||1)+1};
}
module.exports = { splitText, dividePart, documentProgress, mergeRepeated };
