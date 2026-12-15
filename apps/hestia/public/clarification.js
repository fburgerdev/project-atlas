// Older test runs could inherit the running inbox's data directory.
export function isSampleClarification(card) {
  if (card?.type !== 'clarification' || card.person !== 'Sam' || card.waitingOn !== 'Document') return false;
  return (card.id === 'one' && ['alpha', 'beta'].includes(card.source))
    || (card.id === 'dismiss-test' && ['other', 'athena'].includes(card.source))
    || (card.source === 'athena' && ((card.id === 'action' && card.firstActionFor === 'project')
      || (card.id === 'recent' && card.firstActionFor === 'new')));
}

export function clarificationCard(h, card, submit, report) {
  const project = Boolean(card.firstActionFor);
  const keep = project ? 'Leave paused' : 'Keep waiting';
  const field = h('textarea', { class: 'card-text', rows: 2, placeholder: project ? 'Write the first action' : 'Write your own answer', 'aria-label': 'Your answer' });
  let busy = false;
  const choose = async choice => {
    if (busy) return;
    const text = field.value.trim();
    if (choice === 'text' && !text) { field.focus(); return; }
    busy = true;
    try { await submit({ choice, ...(choice === 'text' && { text }) }); }
    catch (err) { report(err.message); }
    finally { busy = false; }
  };
  const button = (label, choice) => h('button', { type: 'button', class: 'btn', onclick: () => choose(choice) }, label);
  return h('div', { class: 'card' },
    h('h2', {}, card.question),
    h('p', { class: 'card-to' }, [card.person, card.waitingOn].filter(Boolean).join(' · ')),
    h('p', { class: 'card-why' }, card.reason || ''),
    ...(card.answer ? [h('p', {}, card.answer.text || (card.answer.choice === 'keep' ? keep : 'Fulfilled'))] :
      [h('div', { class: 'card-actions' }, ...(project ? [] : [button('Mark fulfilled', 'fulfilled')]), button(keep, 'keep')),
        field, button(project ? 'Set first action' : 'Submit answer', 'text')]));
}
