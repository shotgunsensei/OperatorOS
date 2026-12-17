// Only public clip identifiers; no signed URLs, client folders, embeds, or
// network requests. On export this is displayed as a plain-text reference.
export function canonicalPetHomeworkVideo(value:string):string|null {
  if(value!==value.trim())return null;
  if(value==='')return '';
  if(/^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/.test(value))return value;
  if(/^https:\/\/vimeo\.com\/[1-9]\d{5,11}$/.test(value))return value;
  return null;
}
