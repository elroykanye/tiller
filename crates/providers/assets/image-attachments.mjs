import { readFileSync } from 'node:fs';

export default function imageAttachments(pi) {
  let images = JSON.parse(process.env.TILLER_IMAGES || '[]').map(({path, mimeType}) => ({
    type: 'image', mimeType, data: readFileSync(path).toString('base64'),
  }));
  const count = images.length;
  let restoreLiteral = process.env.TILLER_LITERAL_AT === '1';
  if (!count && !restoreLiteral) return;
  pi.on('input', (event, ctx) => {
    if (!images.length && !restoreLiteral) return {action:'continue'};
    if (images.length && ctx.model && !ctx.model.input?.includes('image')) return {action:'handled'};
    const text = restoreLiteral && event.text.startsWith(' @') ? event.text.slice(1) : event.text;
    restoreLiteral = false;
    const attachments = [...(event.images ?? []), ...images];
    images = [];
    return {action:'transform', text, images:attachments};
  });
  if (!count) return;
  let reported = false;
  pi.on('context_with_system', (event, ctx) => {
    if (reported) return;
    const user = [...event.messages].reverse().find(message => message.role === 'user');
    if (Array.isArray(user?.content) && user.content.filter(part => part.type === 'image').length >= count) {
      process.stderr.write('TILLER_IMAGES_ATTACHED '+count+'\n');
      reported = true;
    } else {
      ctx.abort();
    }
  });
}
