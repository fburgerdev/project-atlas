import { deviceLogin } from '../../../codex-device-login.mjs';
import { codexBin, forgetLoginStatus, loginStatus } from './codex.js';

export { deviceLogin };
const flow = deviceLogin({bin:codexBin,invalidate:forgetLoginStatus});
export const signingIn = flow.active;
export async function beginLogin() {
  const status = await loginStatus({maxAgeMs:0});
  if (status.managed) return {managed:true};
  if (status.signedIn) return {signedIn:true};
  return flow.start();
}
