(function (root) {
  'use strict';
  const isContext = rule => rule.kind === 'ai';
  const rulesForPage = (rules, page) => rules.filter(rule => isContext(rule) === (page === 'context-rules'));
  const currentJob = (jobs, busyId, focus, mode) => {
    const matching = jobs.filter(job => (job.mode === 'document') === (mode === 'document'));
    return matching.find(job => job.id === focus) || matching.find(job => job.id === busyId) ||
      matching.find(job => ['queued', 'running', 'cancelling'].includes(job.status)) || matching[0];
  };
  const value = { rulesForPage, currentJob };
  if (typeof module !== 'undefined' && module.exports) module.exports = value;
  else root.ReviewViewState = value;
})(typeof window === 'undefined' ? this : window);
