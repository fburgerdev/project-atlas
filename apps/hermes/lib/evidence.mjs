// The provider reader must establish message and conversation identity from its
// own store. Outlook additionally scopes reads to a configured mailbox.
export async function readEvidence(query, readers) {
  const provider = query.get('provider');
  const conversationId = query.get('conversationId');
  const messageId = query.get('messageId');
  const mailbox = query.get('mailbox');
  if (!provider || !conversationId || !messageId || (provider === 'outlook' && !mailbox)) {
    throw Object.assign(new Error('Missing evidence identity'), { status: 400 });
  }
  if (!Object.hasOwn(readers, provider)) throw Object.assign(new Error('Evidence provider unavailable'), { status: 503 });
  const m = await readers[provider]({ conversationId, messageId, mailbox });
  if (!m || m.messageId !== messageId || m.conversationId !== conversationId || (mailbox && m.mailbox !== mailbox)) {
    throw Object.assign(new Error('No matching message'), { status: 404 });
  }
  return { ...m, provider };
}
