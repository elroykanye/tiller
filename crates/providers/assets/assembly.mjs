const budget = 48 * 1024;
const leadingLimit = 30 * 1024;
const entryLimit = 18 * 1024;
const allowedRoles = new Set(['system','user','assistant','toolResult','custom']);

function contentPart(part) {
  switch (part?.type) {
    case 'text': return {type:'text',text:part.text};
    case 'toolCall': return {type:'toolCall',name:part.name,arguments:part.arguments};
    case 'image': return {type:'image',mimeType:part.mimeType};
    default: return {type:part?.type ?? 'unknown',content_omitted:true};
  }
}

function entry(message, limit) {
  const role = allowedRoles.has(message.role) ? message.role : 'other';
  const content = typeof message.content === 'string'
    ? message.content : Array.isArray(message.content) ? message.content.map(contentPart) : '';
  let details;
  if (role === 'system') {
    details = {
      content, sections:message.sections,
      toolsAdded:message.toolsAdded?.map(({name,description,parameters})=>({name,description,parameters})),
      toolsRemoved:message.toolsRemoved?.map(tool=>({name:tool.name})),
    };
  } else if (role === 'toolResult') {
    details = {toolName:message.toolName,isError:message.isError,content};
  } else {
    details = content;
  }
  const text = typeof details === 'string' ? details : JSON.stringify(details,null,2);
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return {role,text,truncated:false};
  // Back up past any continuation bytes so the stored prefix is still UTF-8.
  let end = limit;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return {role,text:bytes.subarray(0,end).toString('utf8'),truncated:true};
}

export function captureAssembly(messages) {
  const first = messages[0]?.role === 'system' ? entry(messages[0],leadingLimit) : undefined;
  let remaining = budget - (first ? Buffer.byteLength(first.text) : 0);
  const tail = [];
  for (let index=messages.length-1; index>=(first ? 1 : 0) && remaining>0 && tail.length<100; index--) {
    const captured = entry(messages[index],Math.min(remaining,entryLimit));
    tail.push(captured);
    remaining -= Buffer.byteLength(captured.text);
  }
  tail.reverse();
  if (first) tail.unshift(first);
  return {messages:tail,omitted_messages:messages.length-tail.length};
}
