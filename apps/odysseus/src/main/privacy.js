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
function visible(row) {
  return row && !row.incognito && !row.private && !row.sensitive && !sensitive(row.url) && !sensitive(row.pinnedUrl);
}
function forget(history,archive,url) {
  for (const list of [history,archive]) {
    for(let n=list.length-1;n>=0;n--) if(list[n].url===url) list.splice(n,1);
  }
}
module.exports={visible,sensitive,forget};
