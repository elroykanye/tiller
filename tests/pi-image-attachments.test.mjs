import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGM4o+QCRAwQCgAjpgTJI9FUmgAAAABJRU5ErkJggg==';
const packages = new URL('../crates/desktop/pi/node_modules/@earendil-works/', import.meta.url);
const cli = fileURLToPath(new URL('pi-coding-agent/dist/bundle/cli.js', packages));
const extension = fileURLToPath(new URL('../crates/providers/assets/image-attachments.mjs', import.meta.url));

test('bundled Pi delivers exact argument and stdin prompts with the approved image', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'tiller-image-wire-'));
  try {
    const image = join(scratch, 'reference.png');
    await writeFile(image, Buffer.from(png, 'base64'));
    const provider = join(scratch, 'provider.mjs');
    const largePrompt='@describe the image\n'+'日本語'.repeat(16000)+'\n  ';
    await writeFile(provider, `
      import { createAssistantMessageEventStream } from ${JSON.stringify(new URL('pi-ai/dist/index.js', packages).href)};
      export default pi => pi.registerProvider('tiller-fixture', {
        baseUrl:'http://127.0.0.1', apiKey:'local-test-only', api:'tiller-fixture',
        models:[{id:'pixels',name:'Pixels',reasoning:false,input:['text','image'],
          cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:200000,maxTokens:1000}],
        streamSimple(model,context) {
          const latest = context.messages.findLast(message=>message.role==='user');
          const pixel = latest.content.find(part=>part.type==='image');
          const text = latest.content.find(part=>part.type==='text')?.text;
          const expected = process.env.TILLER_FRAMED_STDIN === '1'
            ? '@describe the image\\n' + '日本語'.repeat(16000) + '\\n  '
            : '@describe the image';
          const valid = pixel?.data === ${JSON.stringify(png)} && text===expected;
          const event = {role:'assistant',content:[{type:'text',text:valid?'fixture confirmed approved pixels':'fixture did not receive approved input'}],
            api:model.api,provider:model.provider,model:model.id,stopReason:'stop',timestamp:Date.now(),
            usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
          const stream=createAssistantMessageEventStream();
          stream.push({type:'done',reason:'stop',message:event});
          stream.end();
          return stream;
        },
      });
    `);
    const invoke = input => spawnSync(process.execPath,[cli,'--no-extensions','--no-skills','--no-mcp','--no-context-files','--no-session',
      '--extension',provider,'--extension',extension,'--provider','tiller-fixture','--model','pixels','--mode','json','--print','--',
      ...(input===undefined?[' @describe the image']:[])],
      {cwd:scratch,env:{PATH:process.env.PATH,HOME:scratch,PI_TELEMETRY:'0',PI_OFFLINE:'1',
        ...(input===undefined?{TILLER_LITERAL_AT:'1'}:{TILLER_FRAMED_STDIN:'1'}),
        TILLER_IMAGES:JSON.stringify([{path:image,mimeType:'image/png'}])},input,encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024});
    const run=invoke();
    assert.equal(run.status,0,run.stderr);
    assert.match(run.stderr,/TILLER_IMAGES_ATTACHED 1/,run.stdout.slice(-4500));
    assert.match(run.stdout,/fixture confirmed approved pixels/);
    assert.ok(Buffer.byteLength(largePrompt)>128*1024);
    const large=invoke('.'+largePrompt+'.');
    assert.equal(large.status,0,large.stderr);
    assert.match(large.stderr,/TILLER_IMAGES_ATTACHED 1/);
    assert.ok(large.stdout.includes('fixture confirmed approved pixels'),'The fixture received different prompt bytes or image data');
    await writeFile(image, 'invalid image fixture');
    const rejected=invoke();
    assert.doesNotMatch(rejected.stderr,/TILLER_IMAGES_ATTACHED/);
    assert.doesNotMatch(rejected.stdout,/fixture (confirmed approved pixels|did not receive approved input)/);
  } finally {
    await rm(scratch,{recursive:true,force:true});
  }
});
