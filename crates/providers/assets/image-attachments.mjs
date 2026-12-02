import { readFileSync } from 'node:fs';

export default function imageAttachments(pi) {
  let images = JSON.parse(process.env.TILLER_IMAGES || '[]').map(({path, mimeType}) => ({
    type: 'image', mimeType, data: readFileSync(path).toString('base64'),
  }));
  const count = images.length;
  let restoreLiteral = process.env.TILLER_LITERAL_AT === '1';
  let framedStdin = process.env.TILLER_FRAMED_STDIN === '1';
  if (!count && !restoreLiteral && !framedStdin) return;
  pi.on('input', (event, ctx) => {
    if (!images.length && !restoreLiteral && !framedStdin) return {action:'continue'};
    if (images.length && ctx.model && !ctx.model.input?.includes('image')) return {action:'handled'};
    let text = event.text;
    if (framedStdin) {
      if (text.length < 2 || !text.startsWith('.') || !text.endsWith('.')) return {action:'handled'};
      text = text.slice(1, -1);
      framedStdin = false;
    } else if (restoreLiteral && text.startsWith(' @')) {
      text = text.slice(1);
    }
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
