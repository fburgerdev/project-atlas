// The rules part of sorting: pure functions, no network. What the rules cannot decide
// (which project, whether a reply is needed, a one-line summary) is left to ai.mjs.

// Keep the sender's current words separate from earlier correspondence.
// Both sent-request detection and incoming delivery checks use this boundary.
export function stripQuoted(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^\s*(On .{4,200} wrote:|Am .{4,200} schrieb.{0,200}|-{2,}\s*(Original Message|Ursprüngliche Nachricht|Forwarded message|Weitergeleitete Nachricht)\s*-{2,}|Von:\s.+|From:\s.+@.+)\s*$/i.test(line)) break;
    if (/^\s*>/.test(line)) continue;
    out.push(line);
  }
  return out.join('\n').trim();
}

export const CATEGORIES = {
  code: { label: 'Login code', grey: false },
  reply: { label: 'Reply to you', grey: false },
  project: { label: 'Project', grey: false },
  personal: { label: 'Personal', grey: false },
  whatsapp: { label: 'WhatsApp', grey: false },
  group: { label: 'WhatsApp group', grey: true },
  invite: { label: 'Invitation', grey: false },
  invoice: { label: 'Invoice', grey: false },
  uni: { label: 'University', grey: true },
  shipping: { label: 'Shipping', grey: true },
  newsletter: { label: 'Newsletter', grey: true },
  other: { label: 'Other', grey: true },
};

const get = (headers, name) => (headers || []).find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';

// Automated mail: no person wrote it (after Dot's server/google.js).
const AUTOMATED_FROM = /(^|[<\s"])(no-?reply|do-?not-?reply|donotreply|notifications?|notify|mailer-daemon|postmaster|bounces?|newsletter|news)[^@\s]*@/i;
export function isAutomated(headers) {
  if (AUTOMATED_FROM.test(get(headers, 'From'))) return true;
  const auto = get(headers, 'Auto-Submitted');
  if (auto && !/^no$/i.test(auto.trim())) return true;
  if (/^(bulk|list|junk)$/i.test(get(headers, 'Precedence').trim())) return true;
  if (get(headers, 'List-Unsubscribe') && (get(headers, 'List-Id') || get(headers, 'Feedback-ID') || get(headers, 'Precedence'))) return true;
  return false;
}

// A one-time code: a keyword that says so, and a code near it.
const CODE_WORDS = /(verification|verify|security code|login|log-in|sign[- ]in|one[- ]time|\botp\b|\b2fa\b|two[- ]factor|passcode|bestätigungscode|sicherheitscode|anmeldecode|verifizierungscode|einmalcode|einmal-code|zugangscode|\bcode\b|\bpin\b)/i;
const CODE = /(?<![\w/#.,:=-]|\d[ -])(\d{4,8}(?![ -]?\d)|\d{3}[ -]\d{3}(?![ -]?\d)|(?=[A-Z0-9]{6,8}\b)(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,8})(?![\w/,.:-]\w)/;
const NOT_A_CODE_LINE = /(\d{1,2}[.:]\d{2}\b|€|\$|%|\+\d{2}|\btel\b|phone|straße|str\.|\bplz\b|©|copyright|\b(19|20)\d{2}\b.*\b(19|20)\d{2}\b)/i;

export function extractCode(subject, text) {
  const s = String(subject || '');
  const t = String(text || '').slice(0, 4000);
  if (!CODE_WORDS.test(s) && !CODE_WORDS.test(t.slice(0, 800))) return null;
  const inSubject = CODE.exec(s);
  if (inSubject && CODE_WORDS.test(s) && !/^(19|20)\d{2}$/.test(inSubject[1])) return inSubject[1];
  const lines = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const hit = CODE.exec(lines[i]);
    if (!hit || NOT_A_CODE_LINE.test(lines[i])) continue;
    const near = [lines[i - 1], lines[i], lines[i + 1]].filter(Boolean).join(' ');
    if (CODE_WORDS.test(near)) return hit[1];
  }
  return null;
}

const SHIPPING = /(sendung|paket|lieferung|versand|zustellung|zugestellt|shipped|shipping|delivery|delivered|tracking|unterwegs)/i;
const SHIPPERS = /@([\w-]+\.)*(dhl|dpd|ups|gls|myhermes|hermesworld)\./i;
const INVOICE = /(rechnung|invoice|receipt|quittung|beleg|zahlungsbestätigung|payment (received|confirmation)|your bill|abrechnung)/i;
const INVITE = /^(einladung|invitation|updated invitation|aktualisierte einladung|neuer termin|new event)\b/i;
// Online meetings carry a meeting ID and a passcode that are not login codes.
const MEETING = /(teams\.microsoft\.com\/(l\/)?meet|zoom\.us\/j\/|meet\.google\.com\/|webex\.com\/|besprechungs-id|meeting id|konferenz-id)/i;
const UNI = /@([\w-]+\.)*(uni-koeln|dshs-koeln)\.de/i;

// Rules first. Returns { category, code? }, and `person: true` when a person probably
// wrote it, so the AI should look at it.
// A login code never comes from a contact in his notes, from a conversation he wrote
// in, or with a meeting link.
export function rulesFor({ headers, subject, text, hasCalendar, threadHasSent, knownSender = false }) {
  const from = get(headers, 'From');
  const meeting = MEETING.test(text || '');
  const code = knownSender || threadHasSent || meeting ? null : extractCode(subject, text);
  if (code) return { category: 'code', code };
  if (hasCalendar || INVITE.test(subject || '')) return { category: 'invite' };
  const automated = isAutomated(headers);
  if (threadHasSent && !automated) return { category: 'reply', person: true };
  if (SHIPPERS.test(from) || (automated && SHIPPING.test(subject || ''))) return { category: 'shipping' };
  if (INVOICE.test(subject || '')) return { category: 'invoice' };
  if (automated && UNI.test(from)) return { category: 'uni' };
  if (automated) return { category: 'newsletter' };
  return { category: 'personal', person: true };
}

export function parseFrom(from) {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(String(from || ''));
  if (m) return { name: m[1].trim() || m[2].trim(), email: m[2].trim().toLowerCase() };
  const email = String(from || '').trim().toLowerCase();
  return { name: email, email };
}

// Greyed out: a category that is grey by default, unless the AI found it important.
export const isGrey = (item) => !item.important && !item.replyNeeded && CATEGORIES[item.category]?.grey === true;

// A question may deserve a reply from its recipient without being work for
// Hestia. Never infer permission from a contact, project, urgency or mention.
export function replyContextFor(result) {
  if (result?.category === 'personal' || result?.replyContext === 'personal') return 'personal';
  return result?.replyContext === 'professional' ? 'professional' : 'uncertain';
}

export function allowsReply(item) {
  if (item.unsorted || item.state === 'answered' || item.category === 'personal') return false;
  // A legacy reply flag carries no professional classification. The provider
  // and mailbox alone cannot authorize a draft, even for an older queued item.
  return item.replyContext === 'professional' && (item.source !== 'whatsapp' || item.state === 'new');
}
