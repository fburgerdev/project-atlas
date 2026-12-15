const $=id=>document.getElementById(id);
const content=$('content'),chat=$('chat'),box=chat.querySelector('textarea');
let state,tid,as,page='Chat',decision,epoch=0;
function el(parent,tag,value,cls) {
  const node=document.createElement(tag);
  node.textContent=value ?? '';
  if(cls) node.className=cls;
  parent.append(node);
  return node;
}
function status(s) {$('notice').textContent=s;}
async function call(op,data={}) {
  let res,result;
  const before=epoch;
  try {
    res=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,as,...data})});
    result=await res.json();
  } catch {
    if(before===epoch)clear();
    throw Error('Company access unavailable. Refresh to reconnect.');
  }
  if(!res.ok) {
    if(before===epoch && (res.status===403 || res.status===503)) clear();
    throw Error(result.error);
  }
  return result;
}
function clear(){
  state=null;tid=null;decision=null;epoch++;status('');
  $('workspace').textContent='';$('person').textContent='';
  for(const node of [content,$('views'),$('queue'),$('review')]) node.replaceChildren();
  $('dialog').close();box.value='';chat.hidden=true;
}
function button(parent,label,fn,cls) {
  const b=el(parent,'button',label,cls);
  b.type='button';
  b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){status(e.message);}finally{b.disabled=false;}};
  return b;
}
function field(parent,label,value='',tag='input'){
  const node=el(el(parent,'label',label),tag);
  node.value=value;
  return node;
}
function details(label,body) {
  const d=el(content,'details');
  el(d,'summary',label);el(d,'p',body);
  return d;
}
function navigate(name,thread){
  tid=thread;page=name;box.value='';render();
}
function render() {
  const s=state;
  if(!s)return;
  document.body.classList.toggle('compact',s.prefs.compact);
  $('workspace').textContent=s.workspace;
  $('person').textContent=as?'Working as '+s.id+' · '+s.actor:s.id;
  const views=$('views'),queue=$('queue');
  views.replaceChildren();queue.replaceChildren();content.replaceChildren();
  for(const name of ['Company','Knowledge','Mail','Working files','History','Preferences',...(s.admin?['Agora']:[])])
    button(views,name,()=>navigate(name),page===name?'selected':'');
  if(as)button(views,'Leave employee view',()=>switchUser());
  const sorted=s.threads.slice().sort((a,b)=>b.messages.at(-1).at-a.messages.at(-1).at);
  const inbox=sorted.filter(t=>!t.closed && !(t.resume>Date.now()));
  for(const t of s.prefs.focus?inbox.slice(0,1):inbox)
    button(queue,t.title,()=>navigate('Chat',t.id),t.id===tid?'selected':'');
  if(!inbox.length)el(queue,'small','No open conversations');
  chat.hidden=page!=='Chat';
  if(page==='Chat') {
    const t=s.threads.find(t=>t.id===tid);
    el(content,'h1',t?.title || 'What would you like to work on?');
    if(!s.model)el(content,'small','AI is offline. You can still save notes and exchange work.');
    if(!t)return;
    const row=el(content,'div','','row');
    const op=async(action,extra)=>{await call(action,{thread:tid,...extra});tid=null;await refresh();};
    button(row,t.closed?'Reopen':'Close',()=>op(t.closed?'reopen':'close'));
    button(row,'Later',()=>{
      const date=prompt('Return at',new Date(Date.now()+3600000).toString());
      if(date)return op('defer',{until:Date.parse(date)});
    });
    if(s.model)button(row,'Retry',async()=>{const r=await call('retry',{thread:tid});await refresh();status(r.status);});
    for(const m of t.messages){
      const a=el(content,'article','',m.role);
      el(a,'small',(m.role==='assistant'?'Hestia':m.actor)+' · '+new Date(m.at).toLocaleString());
      el(a,'p',m.body);
    }
    const task=s.tasks.find(x=>x.id===t.task);
    if(task?.owner===s.id && task.state!=='done') {
      for(const kind of task.from===task.to?['complete']:task.state==='question'?['answer']:['clarify','complete'])
        button(content,kind==='clarify'?'Ask for clarification':kind==='answer'?'Answer':'Return result',()=>{
          const text=prompt('Information to send');
          if(text)return preview({kind,id:task.id,text,revision:task.history.length});
        });
    }
    if(t.autoDocument)button(content,'Stop automatic saves for '+t.autoDocument.name,async()=>{
      await call('stopAutoDocument',{thread:t.id});await refresh();
    });
    if(t.proposal)button(content,'Review proposed change',()=>preview(t.proposal),'primary');
    requestAnimationFrame(()=>{
      const pane=content.parentNode;
      pane.scrollTop=pane.scrollHeight-pane.clientHeight>120?pane.scrollHeight:0;
    });
    return;
  }
  el(content,'h1',page);
  if(page==='History')for(const t of sorted)button(content,t.title,()=>navigate('Chat',t.id));
  if(page==='Company'){
    el(content,'h2','My calendar');
    for(const entry of s.calendar)el(content,'p',entry.start+' · '+entry.title);
    const reminder=field(content,'Remind me to');
    const day=field(content,'Date');day.type='date';
    button(content,'Review reminder',()=>preview({kind:'reminder',text:reminder.value,date:day.value}));
    el(content,'h2','My assignments');
    for(const t of s.tasks)button(content,t.history[0].text+' · '+t.state,()=>navigate('Chat',s.threads.find(x=>x.task===t.id)?.id));
    el(content,'h2','Workflows');
    for(const node of s.nodes){
      const a=el(content,'article');
      el(a,'small',node.type+' · '+node.state);
      el(a,'p',node.title);
      if(node.path)el(a,'pre',node.path);
      button(a,'Discuss',()=>{navigate('Chat');box.value='Discuss '+node.title;box.focus();});
    }
    if(!s.nodes.length)el(content,'small','No visible workflow items yet.');
  }
  if(page==='Knowledge'){
    const search=field(content,'Filter notes');
    search.type='search';
    search.oninput=()=>{
      for(const row of content.querySelectorAll('details'))
        row.hidden=!row.querySelector('summary').textContent.toLowerCase().includes(search.value.toLowerCase());
    };
    if(s.model)button(content,'Update Brain',async()=>{
      const result=await call('brain');status('Reviewed '+result.reviewed+' conversations for personal knowledge.');
    });
    for(const path of s.files){
      const d=details(path,'');
      button(d,'Read',async()=>{d.querySelector('p').textContent=(await call('read',{path})).text;});
      button(d,'Lend Read',()=>{
        const to=prompt('Employee ID'),until=Date.parse(prompt('Until which date and time?'));
        if(to)return preview({kind:'lend',path,to,until});
      });
    }
    for(const grant of s.grants)button(content,'Withdraw access · '+grant.path+' · '+grant.to,()=>preview({kind:'withdraw',id:grant.id}));
  }
  if(page==='Mail'){
    for(const m of s.mail)details(m.subject+' · '+m.channel,[new Date(m.date).toLocaleString(),m.from,m.to,m.text].join('\n'));
    if(!s.mail.length)el(content,'small','No mail from assigned connections.');
  }
  if(page==='Working files')for(const f of s.working)details(f.name,f.body);
  if(page==='Preferences'){
    const controls={};
    for(const [key,label] of Object.entries({focus:'Focus on the next thread',background:'Prepare new assignments',compact:'Compact messages'})){
      const f=el(el(content,'label'),'input'); f.type='checkbox';f.checked=s.prefs[key];controls[key]=f;
      el(f.parentNode,'span',label);
    }
    const guide=field(content,'My instructions',s.instructions,'textarea');
    button(content,'Save preferences',async()=>{
      await call('preferences',{instructions:guide.value,...Object.fromEntries(Object.entries(controls).map(([k,f])=>[k,f.checked]))});
      await refresh();
    });
  }
  if(page==='Agora'){
    for(const e of s.people)if(e.id!==s.id)button(content,'Work as '+e.name,()=>switchUser(e.id));
    const guide=field(content,'Company instructions',s.organization.instructions,'textarea');
    button(content,'Review instructions',()=>preview({kind:'policy',change:{kind:'company',instructions:guide.value}}));
    const change=field(content,'Advanced policy proposal','{"kind":"role","id":"sales","parent":"company","name":"Sales"}','textarea');
    button(content,'Review change',()=>preview({kind:'policy',change:JSON.parse(change.value)}));
    el(content,'pre',JSON.stringify(s.organization,null,2));
  }
}
async function preview(action){
  const snapshot=state,thread=tid;
  const result=await call('preview',{thread,action});
  if(!state || snapshot!==state || thread!==tid)return;
  decision=result;
  const p=$('review');p.replaceChildren();
  el(p,'h1','Review · '+action.kind);
  el(p,'p',decision.warning);
  if(decision.document)el(p,'pre',decision.document.body);
  if(decision.passage)el(p,'pre',decision.passage);
  if(decision.recipient)el(p,'p','To '+decision.recipient);
  if(decision.description)el(p,'p',decision.description);
  else if(action.kind==='document') {
    el(p,'h2',(decision.previous?'Replace ':'Save ')+action.name);
    if(decision.previous){
      const old=el(p,'details');
      el(old,'summary','Current version');el(old,'pre',decision.previous.body);
    }
    el(p,'pre',action.body);
    if(decision.canRemember) {
      const label=el(p,'label');
      const remember=el(label,'input');remember.type='checkbox';remember.id='remember';
      el(label,'span',' Automatically save later revisions of this file from this thread. Stop at any time.');
    }
  } else if(['note','delegate','answer','clarify','complete','email'].includes(action.kind)) {
    if(action.kind==='email')el(p,'small','From '+action.channel);
    if(action.kind==='email')el(p,'p','To '+action.to);
    else if(['delegate','note'].includes(action.kind))el(p,'p','To '+state.people.find(e=>e.id===action.to)?.name+' · '+action.to);
    if(action.date)el(p,'p','Due '+action.date);
    if(action.subject)el(p,'h2',action.subject);
    el(p,'pre',action.kind==='email'?action.body:action.text);
  } else el(p,'pre',JSON.stringify(action,null,2));
  if(decision.effects?.length)el(p,'pre',JSON.stringify(decision.effects,null,2));
  $('approve').textContent=decision.duplicateRisk?'Send again anyway':decision.warning && action.kind!=='file'?'Send':'Confirm';
  $('dialog').showModal();
}
async function decide(op){
  $('approve').disabled=true;
  try {await call(op,{token:decision.token,retry:decision.duplicateRisk===true,remember:!!$('remember')?.checked});$('dialog').close();await refresh();}
  catch(e){$('dialog').close();status(e.message);}
  finally{$('approve').disabled=false;}
}
$('cancel').onclick=()=>decide('cancel');
$('approve').onclick=()=>decide('confirm');
async function refresh(){
  const rev=++epoch;
  try {
    const next=await call('state');
    if(rev!==epoch)return;
    if(state && (state.id!==next.id || state.actor!==next.actor || state.generation!==next.generation))clear();
    state=next;
    status(state.unavailable.length?'Unavailable · '+state.unavailable.join(', '):'');
    render();
  } catch(e){if(rev===epoch)clear();status(e.message);}
}
function switchUser(id){clear();as=id;page='Chat';return refresh();}
$('refresh').onclick=refresh;
$('new').onclick=()=>{navigate('Chat');box.focus();};
$('share').onclick=()=>{
  if(!state)return;
  const to=prompt('Send to employee ID\n'+state.people.map(p=>p.name+' · '+p.id).join('\n'));
  if(!to)return;
  const body=prompt('Only this text will be sent',box.value);
  if(body)preview({kind:confirm('Assign as an Athena task? Cancel for a message only.')?'delegate':'note',to,text:body}).catch(e=>status(e.message));
};
chat.onsubmit=async e=>{
  e.preventDefault();
  const submit=chat.querySelector('.primary');
  submit.disabled=true;
  const acting=as;
  try{
    status('Working…');
    const r=await call('chat',{thread:tid,body:box.value});
    if(acting!==as)return;
    tid=r.thread;box.value='';await refresh();
    if(r.status)status(r.status);
  }catch(e){status(e.message);}
  finally{submit.disabled=false;}
};
async function revalidate() {
  const snapshot=state;
  if(!snapshot)return;
  try {
    const next=await call('access');
    if(snapshot!==state)return;
    if(next.generation!==snapshot.generation || next.actor!==snapshot.actor || next.id!==snapshot.id) {
      clear();page='Chat';await refresh();
    }
  } catch(e) {if(snapshot===state)clear();status(e.message);}
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)revalidate();});
setInterval(()=>{if(!document.hidden)revalidate();},15000);
setInterval(()=>{if(!document.hidden && !document.querySelector('dialog[open]') && page==='Chat' && !box.value)refresh();},30000);
await refresh();
