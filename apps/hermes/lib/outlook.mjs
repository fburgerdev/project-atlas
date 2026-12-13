import {historyStart,importPage} from './correspondence.mjs';
import { outlookCredentials } from './outlook-credentials.mjs';
import { jsonExchange } from '../inspector.mjs';
import { classifyMail } from './sync.mjs';

const graph = 'https://graph.microsoft.com/v1.0';
const login = 'https://login.microsoftonline.com';
const error = (status, message) => Object.assign(new Error(message), { status });
const scoped = (type, ...parts) => 'outlook-' + type + '-' + Buffer.from(JSON.stringify(parts)).toString('base64url');
const address = p => p?.emailAddress?.address || '';
const format = p => p?.emailAddress?.name ? p.emailAddress.name + ' <' + address(p) + '>' : address(p);
const inbox = box => box === 'me' ? '/me' : '/users/' + encodeURIComponent(box);

// Graph may render collection keys as /users/key or /users('key') on later pages.
// Keep each key intact, including percent-encoded slashes in immutable IDs.
function graphPath(url) {
  let parsed;
  try { parsed = new URL(url); } catch {}
  if (!parsed || parsed.origin !== 'https://graph.microsoft.com' || parsed.username || parsed.password ||
      parsed.hash || !parsed.pathname.startsWith('/v1.0/')) throw error(502, 'Invalid Microsoft Graph URL.');
  try {
    return parsed.pathname.slice(6).split('/').flatMap(segment => {
      const value = decodeURIComponent(segment);
      const keyed = /^(users|mailfolders|messages)\('((?:[^']|'')+)'\)$/i.exec(value);
      return keyed ? [keyed[1], keyed[2].replaceAll("''","'")] : [value];
    });
  } catch { throw error(502, 'Invalid Microsoft Graph collection path.'); }
}

function continuation(url, box, auth, collection, key) {
  const segments = graphPath(url);
  const owner = segments.shift().toLowerCase();
  const correctOwner = owner === 'me' ? box === 'me' :
    owner === 'users' && (box === 'me' ? [auth.id, auth.email] : [box])
      .some(id => id?.toLowerCase() === segments[0]?.toLowerCase());
  if (owner === 'users') segments.shift();
  const [resource, id, subresource, action] = segments;
  const valid = collection === 'history' ? segments.length === 1 && resource?.toLowerCase() === 'messages' : collection === 'attachments'
    ? segments.length === 3 && resource?.toLowerCase() === 'messages' && id === key && subresource?.toLowerCase() === 'attachments'
    : segments.length === 4 && resource?.toLowerCase() === 'mailfolders' && (id === key || id?.toLowerCase() === 'inbox') &&
      subresource?.toLowerCase() === 'messages' && action?.toLowerCase() === 'delta';
  if (!correctOwner || !valid) throw error(502, 'Microsoft continuation did not match the requested mailbox and collection.');
  return url;
}

export function createOutlook({ dir, credentialDir, store, clientId, request = fetch, now = Date.now }) {
  const credentials = outlookCredentials(dir, credentialDir);
  let auth = credentials.load();
  let pending, access, expiry = 0, queue = Promise.resolve();
  function saveAuth(value) {
    credentials.save(value);
    auth = value;
  }
  const state = () => auth;
  const status = () => ({ configured: Boolean(clientId), account: auth?.email, kind: auth?.kind,
    mailboxes: auth ? Object.entries(state().boxes).map(([name,b]) => ({ name, error: b.error || '' })) : [] });
  async function oauth(tenant, endpoint, params) {
    if (!['organizations', 'consumers'].includes(tenant)) throw error(400, 'Unknown Microsoft account type.');
    const {response:r,data,parseError} = await jsonExchange(endpoint === 'token' ? 'oauth-token' : 'oauth-code', () => request(login + '/' + tenant + '/oauth2/v2.0/' + endpoint, { method: 'POST', redirect: 'error',
      body: new URLSearchParams({ client_id: clientId, ...params }), signal: AbortSignal.timeout(30000) }),params,true);
    if (parseError) throw error(502, 'Invalid Microsoft sign-in response.');
    if (!r.ok) {
      const code = ['authorization_pending','slow_down','expired_token','authorization_declined','invalid_grant','invalid_client','unauthorized_client'].includes(data.error) ? data.error : 'authorization_failed';
      throw Object.assign(error(400, 'Microsoft sign-in: ' + code + '. Check registration or reconnect.'), { code });
    }
    return data;
  }
  async function get(url, token) {
    const parts = graphPath(url);
    const resource = parts.slice(parts[0].toLowerCase() === 'users' ? 2 : 1).map(s => s.toLowerCase());
    const operation = !resource.length ? 'profile' : resource[0] === 'messages' ?
      (resource.length === 2 ? 'message' : 'attachments') : ({2:'folder',3:'messages',4:'delta'})[resource.length];
    const query = new URL(url).searchParams;
    const fields = Object.fromEntries(['select','top'].filter(key=>query.has('$'+key)).map(key=>[key,query.get('$'+key)]));
    const {response:r,data,parseError} = await jsonExchange(operation, () => request(url, { redirect: 'error', signal: AbortSignal.timeout(30000), headers: {
      Authorization: 'Bearer ' + token, Prefer: 'IdType="ImmutableId", outlook.body-content-type="text", odata.maxpagesize=50' } }),fields);
    if (r.status === 429 || r.status === 503) {
      const retry = Number(r.headers.get('Retry-After')) || 0;
      throw Object.assign(error(r.status, 'Microsoft Graph returned ' + r.status + '. Hermes will retry.'), { retry });
    }
    if (!r.ok) throw error(r.status, r.status === 403 ? 'Microsoft denied Inbox access. Check delegated Inbox permission and Exchange sharing.' :
      r.status === 404 ? 'Microsoft could not find this mailbox or message.' : 'Microsoft Graph returned ' + r.status + '.');
    if (parseError) throw error(502, 'Invalid Microsoft Graph response.');
    return data;
  }
  async function graphGet(url) {
    if (!auth || auth.clientId !== clientId) throw error(409, 'Reconnect Outlook using the configured Microsoft registration.');
    async function renew() {
      const t = await oauth(auth.tenant,'token',{ grant_type:'refresh_token', refresh_token:auth.refresh });
      if (!t.access_token) throw error(401,'Reconnect Outlook.');
      if (t.refresh_token) saveAuth({ ...auth, refresh:t.refresh_token });
      access = t.access_token; expiry = now() + t.expires_in * 1000;
    }
    if (!access || expiry < now() + 60000) await renew();
    try { return await get(url, access); } catch (e) {
      if (e.status !== 401) throw e;
      await renew(); return get(url, access);
    }
  }
  async function start(kind) {
    if (!clientId) throw error(409, 'Configure the Microsoft application client ID on the Hermes host.');
    if (!['work','personal'].includes(kind)) throw error(400,'Choose an account type.');
    const tenant = kind === 'work' ? 'organizations' : 'consumers';
    const code = await oauth(tenant,'devicecode',{ scope: 'offline_access User.Read Mail.Read' + (kind === 'work' ? ' Mail.Read.Shared' : '') });
    pending = { kind, tenant, device: code.device_code, expires: now()+code.expires_in*1000, interval: (code.interval || 5)*1000, after:now() };
    return { url:code.verification_uri, code:code.user_code, interval:pending.interval };
  }
  async function finish() {
    if (!pending || now() >= pending.expires) throw error(410,'Sign-in expired. Connect again.');
    if (pending.after > now()) return { pending:true, interval:pending.after-now() };
    let t;
    try { t = await oauth(pending.tenant,'token',{ grant_type:'urn:ietf:params:oauth:grant-type:device_code', device_code:pending.device }); }
    catch (e) {
      if (!['authorization_pending','slow_down'].includes(e.code)) throw e;
      if (e.code === 'slow_down') pending.interval += 5000;
      pending.after = now()+pending.interval;
      return { pending:true, interval:pending.interval };
    }
    const { tenant, kind } = pending; pending = null;
    if (!t.refresh_token || !t.access_token) throw error(401,'Offline mailbox access was not granted.');
    const me = await get(graph+'/me?$select=id,mail,userPrincipalName', t.access_token);
    if (!me.id) throw error(502,'Microsoft did not return an account ID.');
    if (auth && auth.id !== me.id) throw error(409,'Disconnect the current Outlook account before switching accounts.');
    await get(graph+'/me/mailFolders/inbox/messages?$top=1&$select=id', t.access_token);
    const folder = await get(graph+'/me/mailFolders/inbox?$select=id', t.access_token);
    if (!folder.id) throw error(502,'Microsoft did not return the Inbox folder ID.');
    saveAuth({ id:me.id, email:me.mail || me.userPrincipalName, tenant, kind, clientId,
      refresh:t.refresh_token, boxes: { ...auth?.boxes, me: { ...auth?.boxes.me, folderId: folder.id } } });
    access = t.access_token; expiry = now()+t.expires_in*1000;
    return status();
  }
  async function add(name) {
    if (auth?.kind !== 'work') throw error(400,'Shared mailboxes require a connected work or school account.');
    name = String(name).trim().toLowerCase();
    if (!/^[^\s/@?#]+@[^\s/@?#]+\.[^\s/@?#]+$/.test(name) || name === auth.email?.toLowerCase()) throw error(400,'Enter a shared mailbox email address.');
    await graphGet(graph+inbox(name)+'/mailFolders/inbox/messages?$top=1&$select=id');
    const folder = await graphGet(graph+inbox(name)+'/mailFolders/inbox?$select=id');
    if (!folder.id) throw error(502,'Microsoft did not return the Inbox folder ID.');
    auth.boxes[name] = { ...auth.boxes[name], folderId: folder.id }; saveAuth(auth); return status();
  }
  function remove(name) {
    if (name === 'me') throw error(400,'Disconnect to remove the primary mailbox.');
    if (name && (!auth || !Object.hasOwn(auth.boxes,name))) throw error(404,'Unknown mailbox.');
    for (const [id,i] of Object.entries(store.data.items)) {
      if (i.provider === 'outlook' && i.account === auth?.id && (!name || i.mailbox === name)) delete store.data.items[id];
    }
    for (const [id,i] of Object.entries(store.data.outlookHistory || {})) {
      if (i.account === auth?.id && (!name || i.mailbox === name)) delete store.data.outlookHistory[id];
    }
    store.save();
    if (name) { delete auth.boxes[name]; saveAuth(auth); }
    else { credentials.clear(); auth = pending = access = null; }
    return status();
  }
  async function message(box, raw) {
    if (!auth || !Object.hasOwn(state().boxes,box)) throw error(404,'Mailbox disconnected.');
    if (!raw || raw === '.' || raw === '..') throw error(404,'Unknown Outlook message.');
    const base = graph+inbox(box)+'/messages/'+encodeURIComponent(raw);
    const m = await graphGet(base+'?$select=id,subject,conversationId,from,toRecipients,ccRecipients,body,receivedDateTime,internetMessageHeaders,hasAttachments');
    if (m.id !== raw) throw error(404,'Unknown Outlook message.');
    const attachments = [];
    // Graph's hasAttachments excludes inline-only mail.
    let page = base+'/attachments?$select=id,name,contentType,size,isInline';
    while (page) {
      const data = await graphGet(page);
      for (const a of data.value) attachments.push({part:a.id,name:a.name,type:a.contentType,size:a.size,inline:a.isInline});
      page = data['@odata.nextLink'] && continuation(data['@odata.nextLink'], box, auth, 'attachments', raw);
    }
    const from = format(m.from);
    const files = attachments.map(a=>a.name);
    return { scope:{ provider:'outlook', source:'outlook', account:auth.id, mailbox:box, mailboxKey:scoped('b',auth.id,box), attachments }, id:scoped('m',auth.id,box,m.id),
      threadId:scoped('c',auth.id,box,m.conversationId || m.id), date:Date.parse(m.receivedDateTime), from,
      to:(m.toRecipients || []).map(format).join(', '), cc:(m.ccRecipients || []).map(format).join(', '),
      subject:m.subject || '', text:m.body?.content || '', headers:[{name:'From',value:from},...(m.internetMessageHeaders || [])],
      attachments, files, hasCalendar:files.some(n=>/\.ics$/i.test(n)) };
  }
  async function original(id, mailboxKey) {
    let parts;
    try { parts = JSON.parse(Buffer.from(id.slice(10),'base64url')); } catch {}
    if (!id.startsWith('outlook-m-') || !Array.isArray(parts) || parts.length !== 3 || parts.some(p=>typeof p !== 'string') ||
        !auth || parts[0] !== auth.id || scoped('m',...parts) !== id) throw error(404,'Unknown Outlook message.');
    if (mailboxKey !== undefined && mailboxKey !== scoped('b',parts[0],parts[1])) throw error(404,'Unknown Outlook mailbox.');
    return message(parts[1],parts[2]);
  }
  async function historyPage(box,b) {
    if (b.windowStart!==historyStart) {
      delete b.historyCursor;
      delete b.latest;
      delete b.newest;
      b.windowStart=historyStart;
    }
    const query = new URLSearchParams({
      '$select':'id,from,toRecipients,ccRecipients,sentDateTime,receivedDateTime,isDraft',
      '$top':'100', '$orderby':'receivedDateTime desc', '$filter':'receivedDateTime ge '+new Date(historyStart).toISOString()
    });
    const first = graph + inbox(box) + '/messages?' + query;
    const page = await graphGet(b.historyCursor ? continuation(b.historyCursor,box,auth,'history') : first);
    const history = store.data.outlookHistory ??= {};
    const own = (box === 'me' ? auth.email : box).toLowerCase();
    let reached = false;
    for (const message of page.value) {
      if (message.isDraft || !message.id) continue;
      const id = scoped('m',auth.id,box,message.id);
      if (id === b.latest) reached = true;
      b.newest ||= id;
      const sent = address(message.from).toLowerCase() === own;
      const participants = sent ? [...message.toRecipients || [],...message.ccRecipients || []] : [message.from];
      history[id] = {...history[id],id,provider:'outlook',account:auth.id,mailbox:box,fromMe:sent,
        date:Date.parse(sent ? message.sentDateTime : message.receivedDateTime),
        participants:participants.filter(p => address(p)).map(p => ({email:address(p),name:p.emailAddress.name}))};
    }
    store.save();
    const next = page['@odata.nextLink'];
    b.historyCursor = next && !reached ? continuation(next,box,auth,'history') : '';
    if (!b.historyCursor) { b.latest = b.newest; delete b.newest; }
    saveAuth(auth);
    const records=Object.fromEntries(Object.entries(history).filter(([,m])=>m.account===auth.id && m.mailbox===box));
    await importPage({root:dir,provider:'Outlook',account:own,records,
      read:id=>original(id),save:()=>store.save()});
  }
  async function sync(deps) {
    if (!auth) return;
    for (const [box,b] of Object.entries(state().boxes)) {
      if (b.retryAt > now()) continue;
      if (deps.history) {
        try { await historyPage(box,b); }
        catch (err) {
          if (err.status === 410) delete b.historyCursor;
          if (err.retry) { b.retryAt = now() + err.retry * 1000; continue; }
        }
      }
      const first = graph+inbox(box)+'/mailFolders/inbox/messages/delta?$select=id,isRead';
      try {
        for (let count=0; count<20; count++) {
          const page = await graphGet(b.cursor ? continuation(b.cursor, box, auth, 'delta', b.folderId) : first);
          const next = page['@odata.nextLink'] || page['@odata.deltaLink'];
          continuation(next, box, auth, 'delta', b.folderId);
          for (const m of page.value) {
            const id = scoped('m',auth.id,box,m.id), item = store.data.items[id];
            if (m['@removed'] || m.isRead) {
              if (item?.state === 'new') { item.state='read-elsewhere'; item.doneAt=now(); }
            } else if (!item && m.isRead === false) {
              let detail;
              try { detail = await message(box,m.id); } catch (e) { if (e.status === 404) continue; throw e; }
              store.data.items[id] = await classifyMail(store, detail, deps);
            }
            if (b.remaining) delete b.remaining[id];
          }
          if (!page['@odata.nextLink'] && b.remaining) {
            for (const id of Object.keys(b.remaining)) {
              const i = store.data.items[id];
              if (i?.state === 'new') { i.state='read-elsewhere'; i.doneAt=now(); }
            }
            delete b.remaining;
          }
          store.save(); // Publish the page before advancing the local cursor. Replay is idempotent.
          b.cursor=next; b.error=''; saveAuth(auth);
          if (!page['@odata.nextLink']) {
            // Delta may never mention an unread message again. Only retry
            // after applying removals and reads for this authorized mailbox.
            if (deps.ai) for (const item of Object.values(store.data.items)) {
              if (deps.ready?.() === false) break;
              if (!item.classificationPending || item.state !== 'new' || item.provider !== 'outlook' ||
                  item.account !== auth.id || item.mailbox !== box) continue;
              let detail;
              try { detail = await original(item.id, item.mailboxKey); }
              catch (e) { if (e.status === 404) continue; throw e; }
              const reviewed = await classifyMail(store, detail, deps);
              if (item.state === 'new') {
                store.data.items[item.id] = reviewed;
                store.save();
              }
            }
            break;
          }
        }
      } catch (e) {
        if (e.retry) b.retryAt = now() + e.retry * 1000;
        if (e.status === 410) {
          delete b.cursor;
          b.remaining = Object.fromEntries(Object.values(store.data.items).filter(i=>i.account === auth.id && i.mailbox === box && i.state === 'new').map(i=>[i.id,true]));
        }
        b.error = e.status ? e.message : 'Outlook sync interrupted. Hermes will retry.'; saveAuth(auth);
      }
    }
  }
  const serial = fn => (...args) => {
    const result = queue.then(()=>fn(...args)); queue = result.catch(()=>{}); return result;
  };
  return { status, start:serial(start), finish:serial(finish), add:serial(add), remove:serial(remove), original:serial(original), sync:serial(sync) };
}
