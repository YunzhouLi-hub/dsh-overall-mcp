(() => {
  const panel = document.querySelector('.omkt-skill-browser');
  const pager = panel?.querySelector('.omkt-pager');
  const size = pager?.querySelector('select[aria-label="每页条数"]');
  if (!size || !size.offsetWidth) throw new Error('Skill 市场未显示每页条数');
  const bounds = panel.getBoundingClientRect();
  const issues = [];
  if (pager.scrollHeight > pager.clientHeight + 1) {
    issues.push({ label: '分页栏高度不足', available: pager.clientHeight, required: pager.scrollHeight });
  }
  for (const control of pager.querySelectorAll('button,select')) {
    const rect = control.getBoundingClientRect();
    const label = control.getAttribute('aria-label');
    if (!rect.width || !rect.height || rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1 ||
        rect.left < bounds.left - 1 || rect.right > bounds.right + 1) {
      issues.push({ label, control: rect.toJSON(), panel: bounds.toJSON() });
      continue;
    }
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (!control.disabled && !control.contains(hit)) issues.push({ label, blockedBy: hit?.tagName ?? '视口外' });
  }
  return issues;
})()
