// Only a whole, standalone instruction has a synchronous shortcut. Everything
// else needs conversation context through the normal attributed review.
export function projectTitle(text) {
  if (typeof text !== 'string' || text.length > 200 || /[\r\n]/.test(text)) return null;
  const match = text.trim().match(/^(?:please +)?create +(?:(?:a|the) +)?(?:new +)?(?:athena +)?project +(?:(?:called|named) +)?([\p{L}\p{N}][\p{L}\p{N} -]{0,99})[.!]?$/iu);
  if (!match) return null;
  const title = match[1].trim();
  if (title.split(/ +/).length > 8 || /\b(?:and|or|but|unless|if|when|maybe|instead|after|before|with|without|in|for|from|under|to|using|then|please|later|first|file|folder|directory|repo|repository|branch|code|github|template|example|scaffold|structure|called|named|not|never|as|only|except|once|until|files|plan|proposal|description|instructions|config|settings|setup|next|action)\b/i.test(title)) return null;
  return title;
}
