// Restrict deployment to named remote heads. Tags, revision expressions and
// Git's previous-checkout syntax must never select what an instance executes.
export function appBranch(value = 'main') {
  if (typeof value !== 'string' || value.length > 150 || value === 'HEAD' ||
      value.includes('..') || value.startsWith('refs/') ||
      !value.split('/').every(part => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part)
        && !part.endsWith('.') && !part.endsWith('.lock'))) throw Error('Invalid app branch');
  return value;
}
