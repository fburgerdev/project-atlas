import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

const peers = { chronos:'Chronos',hermes:'Hermes',atlas:'Atlas',hestia:'Hestia',athena:'Athena',operator:'Local operator',microsoft:'Microsoft',anthropic:'Anthropic',codex:'ChatGPT (Codex)',claude:'Claude Code',whatsapp:'WhatsApp',github:'GitHub' };
const operations = [];
const routes = [];
const workflows = {
  chronos:'Chronos resolves local participants using Hermes contact identities and groups.',
  atlas:'Atlas probes the health endpoint before advertising Hermes as available.',
  hestia:'Hestia requests mail or chat data. Hermes checks the applicable grant, reads the source and returns the result. Hestia marks accepted handoffs and filed waiting events through separate writes.',
  athena:'Athena polls changes with a cursor, selects a published message and requests its exact evidence before updating a waiting row.',
  operator:'The local inbox requests provider state or an action. Hermes checks the request, updates the source where needed and returns the result.'
};
function incoming(from, method, route, title) {
  const id = from + '-' + (route==='/api/mail/contact-review'?method.toLowerCase()+'-':'') + route.replace(/^\//,'').replace(/[^a-z0-9]+/g,'-');
  operations.push({ id, from, to:'hermes', method, route, title, description:workflows[from], requestFields:['kind','ids','result','thread','mailbox','since','t','q','max'], responseFields:['ok','error','changes','done','failed','files','categories','connected'] });
  routes.push({ id, from, method, pattern:new RegExp('^' + route.replace(/:[a-z]+/g,'[^/]+') + '$') });
}
incoming('hestia','GET','/api/mail/contact-review','Review proposed identities');
incoming('hestia','POST','/api/mail/contact-review','Promote or defer selected identities');
incoming('chronos','GET','/api/hierarchy','Read contact hierarchy');
incoming('operator','POST','/api/hierarchy/cleanup','Apply approved contact cleanup');
incoming('atlas','GET','/api/health','Check availability');
incoming('operator','GET','/settings/gmail','Open Atlas Gmail settings');
for (const [path,title] of Object.entries({state:'Read inbox state','outlook/status':'Read mailbox status','code/:id':'Read a login code','text/:id':'Read original text'})) incoming('operator','GET','/api/'+path,title);
for (const [path,title] of Object.entries({'whatsapp/link':'Link WhatsApp',sync:'Synchronize sources',ack:'Acknowledge items','code/:id/copied':'Finish copied code','outlook/connect':'Start sign-in','outlook/finish':'Finish sign-in','outlook/add':'Add mailbox','outlook/remove':'Remove mailbox','outlook/disconnect':'Disconnect Outlook'})) incoming('operator','POST','/api/'+path,title);
for (const [path,title] of Object.entries({changes:'Read feed changes',evidence:'Resolve message evidence',since:'Read mail since cursor',search:'Search Gmail',handoff:'Read handoff queue',waiting:'Read waiting events','whatsapp/message':'Read exact chat message','whatsapp/since':'Read chat activity','thread/:id':'Read mail thread','message/:id':'Read mail message','attachment/:id/:part':'Download attachment'})) incoming('hestia','GET','/api/mail/'+path,title);
incoming('hestia','GET','/api/text/:id','Read conversation text');
incoming('hestia','POST','/api/mail/waiting/:id/done','Mark waiting event filed');
incoming('hestia','POST','/api/mail/handoff/:id/taken','Record accepted handoff');
incoming('athena','GET','/api/mail/changes','Read feed changes');
incoming('athena','GET','/api/mail/evidence','Resolve message evidence');
incoming('athena','GET','/api/mail/waiting','Read outgoing request events');
incoming('athena','POST','/api/mail/waiting/:id/done','Acknowledge outgoing request');
for (const [id,to,method,route,title] of [
  ['accounts','atlas','GET','/api/gmail-access','Discover Gmail account'],
  ['grant','atlas','POST','/api/gmail-access/check','Verify Gmail permission'],
  ['broker','atlas','POST','/api/gmail-access/request','Forward authorized Gmail operation'],
  ['oauth-code','microsoft','POST','/:tenant/oauth2/v2.0/devicecode','Start device authorization'],
  ['oauth-token','microsoft','POST','/:tenant/oauth2/v2.0/token','Exchange or refresh authorization'],
  ['profile','microsoft','GET','/v1.0/me','Identify signed-in mailbox'],
  ['folder','microsoft','GET','/v1.0/:mailbox/mailFolders/inbox','Resolve inbox folder'],
  ['messages','microsoft','GET','/v1.0/:mailbox/mailFolders/inbox/messages','Verify inbox read permission'],
  ['delta','microsoft','GET','/v1.0/:mailbox/mailFolders/:folder/messages/delta','Read incremental inbox changes'],
  ['message','microsoft','GET','/v1.0/:mailbox/messages/:id','Read original mail'],
  ['attachments','microsoft','GET','/v1.0/:mailbox/messages/:id/attachments','List attachment metadata'],
  ['wa-version','whatsapp','CALL','fetchLatestBaileysVersion','Resolve supported client version'],
  ['wa-group','whatsapp','CALL','groupMetadata','Resolve group name'],
  ['classify','anthropic','POST','/v1/messages','Classify mail and chat activity'],
  ['classify-codex','codex','CALL','runModel','Classify mail and chat activity with ChatGPT'],
  ['classify-claude','claude','CALL','runModel','Classify mail and chat activity with Claude'],
  ['wa-connect','whatsapp','CALL','makeWASocket','Connect linked device'],
  ['tokens','github','GET','/repos/fburgerdev/project-atlas/contents/packages/lib-ui/tokens.css','Refresh shared styles']
]) operations.push({id,from:'hermes',to,method,route,title,description:title+' during provider setup, synchronization or a requested read.'});
operations.push({id:'socket',from:'whatsapp',to:'hermes',method:'CALL',route:'messages.upsert',title:'Receive linked chat messages',description:'The linked device delivers messages. Hermes saves them by chat and classifies settled conversations on its timer.'});
const previews = {
  accounts:[[],['accounts']], grant:[['action','versioned','revision'],['allowed','revision']],
  broker:[['action','method','body'],['messages','threads','history','labels','resultSizeEstimate','payload','data','size','labelIds']],
  'oauth-code':[['scope'],['interval','expires_in','error']], 'oauth-token':[['grant_type'],['expires_in','scope','error']],
  profile:[['select'],['id','mail']], folder:[['select'],['id']], messages:[['select','top'],['value']],
  delta:[['select'],['value']], message:[['select'],['hasAttachments','body','subject']], attachments:[['select'],['value']],
  'wa-version':[[],['version','isLatest']], 'wa-group':[['group'],['participants','subject']],
  'wa-connect':[['version','browser','syncFullHistory'],['ev']], classify:[['model','messages'],['content','usage']],
  'classify-codex':[[],[]], 'classify-claude':[[],[]],
  tokens:[[],['bytes']], socket:[['fromMe','group','text'],['stored']]
};
for (const op of operations) {
  if (previews[op.id]) [op.requestFields,op.responseFields] = previews[op.id];
  if (op.id === 'broker') op.requestPolicy = {method:{enum:['GET','POST']},action:{enum:['inbox-sync','read']}};
  if (op.id === 'grant') op.responsePolicy = {allowed:'boolean'};
  if (op.id === 'wa-connect') op.requestPolicy = {syncFullHistory:'boolean'};
  if (op.id === 'tokens') op.responsePolicy = {bytes:'number'};
  if (op.id === 'socket') op.responsePolicy = {stored:'boolean'};
}
export const catalog = {app:'hermes', nodes:Object.entries(peers).map(([id,title])=>({id,title})), operations};
for (const op of operations) {
  const params = [...op.route.matchAll(/:(\w+)/g)].map(match => match[1]);
  const query = {'/api/mail/search':'q and optional max','/api/mail/changes':'since and optional gmailSince',
    '/api/mail/evidence':'Provider and scoped message identifiers','/api/mail/since':'t timestamp','/api/mail/whatsapp/since':'t timestamp',
    '/api/mail/whatsapp/message':'chat and id','/api/ack':'JSON ids','/api/outlook/connect':'Mailbox kind',
    '/api/outlook/add':'Mailbox address','/api/outlook/remove':'Mailbox address','/api/mail/waiting/:id/done':'JSON result',
    '/api/mail/handoff/:id/taken':'JSON thread'}[op.route];
  op.inputs = [...params,...(query ? [query] : []),...(previews[op.id]?.[0] || [])].join(', ') || 'No parameters.';
  if(op.route==='/api/mail/contact-review') {
    op.requestFields=[];
    op.responseFields=['total','ok'];
    op.inputs=op.method==='GET'?'Authorized account':'Contact IDs and personal, work or later decision';
  }
  if (op.route === '/api/mail/evidence') op.inputs = 'provider, conversationId, messageId, mailbox for Outlook, account for scoped Gmail reads';
  if (op.id === 'oauth-code') op.inputs = 'Tenant, client_id and requested scope.';
  if (op.id === 'oauth-token') op.inputs = 'Tenant, client_id, grant_type and the matching device code or refresh token.';
  if (op.from === 'hermes') op.access = {atlas:'Atlas broker; Gmail operations use the applicable account grant.',microsoft:op.id.startsWith('oauth-') ? 'Configured Microsoft OAuth client.' : 'Authorized Outlook mailbox.',whatsapp:'WhatsApp provider client.',anthropic:'Configured Anthropic API key.',codex:'Signed-in Codex CLI.',claude:'Signed-in Claude Code CLI.',github:'Repository contents access.'}[op.to];
  else if (op.from === 'athena') op.access = 'Athena service credential, Hermes key when configured, and the applicable source grant.';
  else if (op.from === 'hestia') op.access = 'Hermes key when configured. Gmail reads require the applicable account grant.';
  else if (op.from === 'whatsapp') op.access = 'Linked WhatsApp session.';
  else if (op.route === '/api/hierarchy/cleanup') {
    op.access = 'Local operator JSON request over loopback with the Hermes UI header.';
    op.inputs = 'Approved changes with source contact IDs and titles, new title or null, and optional organisation kind.';
    op.description = 'Hermes validates the batch, preserves historical contact IDs and returns the updated directory.';
    op.requestFields = [];
    op.responseFields = [];
  }
  else if (op.route.startsWith('/api/outlook/') && op.method === 'POST') op.access = 'JSON request from Outlook settings; cross-site requests rejected.';
  else op.access = op.from === 'operator' ? 'Hermes operator interface. Gmail actions require a local UI request and account grant.' : 'Service health endpoint.';
  if (op.id === 'broker') op.sequence = [['hermes','atlas','Request authorized Gmail operation'],['atlas','Gmail','Call Gmail for authorized account'],['atlas','hermes','Return broker result']];
  if (op.route === '/api/sync') op.sequence = [['operator','hermes','Request sync'],['hermes','microsoft','Sync configured Outlook mailboxes'],['hermes','atlas','Request authorized Gmail sync when configured'],['hermes','operator','Report completion']];
}
export function match(method,path,headers) {
  const matches = routes.filter(r=>r.method===method && r.pattern.test(path));
  return (matches.find(r=>headers['x-atlas-athena']!==undefined && r.from==='athena' || headers.authorization && r.from==='hestia') || matches[0])?.id;
}
let observer;
export function observe(inspector) { observer = inspector; }
const inspection = new AsyncLocalStorage();
export function inspectorRead(work) { return inspection.run(true,work); }
export function outgoing(id,work,request) {
  if (!observer || inspection.getStore()) return work();
  const payload = {request};
  return observer.outgoing(id,async () => {
    const result = await work();
    payload.response = result;
    return result;
  },payload);
}
// Parse once on the caller's normal path. Return the transport status to the journal
// while leaving existing response validation and error mapping with the client.
export async function jsonExchange(id,work,request,parseErrorBody = false) {
  const payload = {request};
  let parseError;
  async function receive() {
    const response = await work();
    if (response.ok || parseErrorBody) {
      try { payload.response = await response.json(); }
      catch (error) { parseError = error; }
    }
    return response;
  }
  const response = observer && !inspection.getStore() ? await observer.outgoing(id,receive,payload) : await receive();
  return {response,data:payload.response,parseError};
}

const key = value => createHash('sha256').update(value).digest('hex');
export function childrenFor(items) {
  return async parent => {
    const sources = ['gmail','outlook','whatsapp'];
    if (!parent) return sources.map(id=>({id,title:{gmail:'Gmail',outlook:'Outlook',whatsapp:'WhatsApp'}[id],hasChildren:true}));
    const source = parent.split('-')[0];
    if (!sources.includes(source)) return [];
    const groups = new Map();
    for (const item of await items(source)) {
      const id = source+'-'+key(JSON.stringify([item.account,item.mailbox,item.chat || item.conversationId || item.threadId || item.id]));
      if (!groups.has(id)) groups.set(id,[]);
      groups.get(id).push(item);
    }
    if (source===parent) return [...groups].map(([id,rows])=>({id,title:rows[0].subject || rows[0].fromName || 'Conversation',hasChildren:true}));
    return (groups.get(parent)||[]).map(item=>({id:'item-'+key(item.id),title:item.summary || item.subject || 'Message',hasChildren:false}));
  };
}
