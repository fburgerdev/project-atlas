'use strict';
// Local only. Match DNS labels, never substrings in someone else's host.
const privateHost=/(^|\.)(tinder|bumble|hinge|grindr|okcupid|badoo|feeld|match|pornhub|xvideos|xnxx|xhamster|redtube|onlyfans|dating|porn)\.(?:com|org|net|de|app|co|co\.uk)$/i;
function sensitive(value) {
  try {
    const url=new URL(value);
    return privateHost.test(url.hostname.replace(/\.$/,'')) ||
      /(?:^|\/)(?:porn|adult-videos|dating)(?:\/|$)/i.test(url.pathname);
  } catch {return false;}
}
// OAuth redirects must still reach the browser's regular login session.
// Exclude their transient URLs from storage without redirecting the login.
function transient(value) {
  if(!value) return false;
  try {
    const url=new URL(value);
    const secret=/^(?:access_token|refresh_token|id_token|token|password|signature|sig|code|api_key|x-amz-signature|x-goog-signature)$/i;
    return !!(url.username || url.password) ||
      [...url.searchParams.keys(),...new URLSearchParams(url.hash.slice(1).split('?').pop()).keys()].some(key=>secret.test(key));
  } catch {return false;}
}
function portableHistory(rows) {
  const clean=[];
  for(const row of rows.filter(visible)) {
    try {
      const url=new URL(row.url);
      if(!['http:','https:'].includes(url.protocol)) continue;
      const address=url.origin+url.pathname;
      const title=String(row.title || '').replaceAll(row.url,address);
      clean.push({url:address,title,visits:row.visits,lastVisit:row.lastVisit});
    } catch {continue;}
  }
  return clean;
}
function visible(row) {
  return row && !row.incognito && !row.private && !row.sensitive && !sensitive(row.url) && !sensitive(row.pinnedUrl) && !transient(row.url) && !transient(row.pinnedUrl);
}
function forget(history,archive,url) {
  for (const list of [history,archive]) {
    for(let n=list.length-1;n>=0;n--) if(list[n].url===url) list.splice(n,1);
  }
}
module.exports={visible,sensitive,forget,portableHistory};
