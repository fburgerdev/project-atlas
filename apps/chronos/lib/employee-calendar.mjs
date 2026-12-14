import {normalise} from './model.mjs';

// The assignment supplies the date and audience. No guest invitation, Google
// publication, availability query or cross-employee booking is implied.
export function employeeCalendar(tasks,id) {
  return tasks.filter(t=>t.to===id && t.date && t.state!=='done').map(t=>normalise({
    id:t.id,title:t.history[0].text,start:t.date,allDay:true,kind:'action'
  },null,new Date(t.history[0].at))).sort((a,b)=>a.start.localeCompare(b.start));
}
