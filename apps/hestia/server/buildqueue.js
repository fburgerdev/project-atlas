// Read-only inspection while a plan is being discussed.
import { readDefaultBranch } from './repos.js';

export async function inspect(repo, file = '') {
  return (await readDefaultBranch(repo, file)).slice(0, file ? 120000 : 60000);
}
