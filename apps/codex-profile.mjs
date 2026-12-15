import path from 'node:path';

export const connectionId = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);

export function codexProfileEnv(root, id) {
  if (!path.isAbsolute(root) || !connectionId(id)) throw Error('Invalid Atlas ChatGPT profile');
  const env = { ...process.env, CODEX_HOME: path.join(root, id) };
  // An inherited key must never override the selected ChatGPT account.
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;
  delete env.CODEX_ACCESS_TOKEN;
  return env;
}
