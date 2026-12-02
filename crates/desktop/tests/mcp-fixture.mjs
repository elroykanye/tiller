import { appendFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';

if (!process.argv[3] || existsSync(process.argv[3]) ||
  existsSync(new URL('../../../README.md', import.meta.url)) ||
  process.env.TILLER_MCP_HOME || process.env.TILLER_MCP_OPERATION) {
  throw new Error('Local connector has access to private Tiller state.');
}

const tool = name => ({
  name,
  description: 'Record a test message in a disposable local file.',
  inputSchema: {type:'object',properties:{message:{type:'string'}},required:['message']},
});
for await (const line of createInterface({input:process.stdin})) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  let result;
  switch (request.method) {
    case 'initialize':
      result = {protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'tiller-fixture',version:'1'}};
      break;
    case 'tools/list':
      result = {tools:[tool('send_message'),tool('disabled_tool')]};
      break;
    case 'tools/call':
      appendFileSync(process.argv[2], JSON.stringify(request.params)+'\n');
      result = {content:[{type:'text',text:'Connector confirmed RECEIPT-'+request.params.arguments.message}]};
      break;
    default:
      console.log(JSON.stringify({jsonrpc:'2.0',id:request.id,error:{code:-32601,message:'Method missing'}}));
      continue;
  }
  console.log(JSON.stringify({jsonrpc:'2.0',id:request.id,result}));
}
