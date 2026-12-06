'use client';

import {useState} from 'react';
import {csvParseRows} from 'd3-dsv';
import {Button,Flex,Table,Text,TextField} from '@radix-ui/themes';
import {Choice,request} from './workspace';

type Dataset={path:string;version:string;read:number;columns:string[];rows:string[][]};
function parseTable(path:string,text:string):Pick<Dataset,'columns'|'rows'>{
  if(path.toLowerCase().endsWith('.csv')){
    const [columns,...rows]=csvParseRows(text.replace(/^\uFEFF/,''));
    if(!columns?.length||rows.some(r=>r.length!==columns.length))throw Error('Choose a CSV with a header and equal-width rows.');
    return {columns,rows};
  }
  const data:unknown=JSON.parse(text);
  if(!Array.isArray(data)||!data.length||data.some(v=>v===null||typeof v!=='object'||Array.isArray(v)))throw Error('Choose a JSON array of records.');
  const columns=Array.from(new Set(data.flatMap(v=>Object.keys(v))));
  return {columns,rows:data.map(v=>columns.map(k=>v[k]==null?'':typeof v[k]==='object'?JSON.stringify(v[k]):String(v[k])))};
}
export function ResearchData({project,files}:{project:string;files:string[]}){
  const [path,setPath]=useState(''),[data,setData]=useState<Dataset>(),[column,setColumn]=useState('0'),[problem,setProblem]=useState(''),[busy,setBusy]=useState(false);
  async function load(){setBusy(true);setProblem('');setData(undefined);try{const f=await request<{text:string;version:string}>('projects/'+project+'/editor?'+new URLSearchParams({path}));const t=parseTable(path,f.text);
    if(!t.columns.length||t.columns.length>200)throw Error('Choose a table with 1–200 columns.');setData({...t,path,version:f.version,read:Date.now()});setColumn('0');
  }catch(e){setProblem((e as Error).message)}finally{setBusy(false)}}
  const raw=data?.rows.map(r=>r[Number(column)]?.trim()||'')||[];
  const values=raw.filter(v=>v!==''&&Number.isFinite(Number(v))).map(Number);
  const min=values.length?values.reduce((a,b)=>Math.min(a,b)):0,max=values.length?values.reduce((a,b)=>Math.max(a,b)):0;
  const bins=Array<number>(max===min?1:Math.min(10,Math.ceil(Math.sqrt(values.length)))).fill(0);
  for(const v of values){const i=max===min?0:Math.min(bins.length-1,Math.floor((v-min)/(max-min)*bins.length));bins[i]++}
  const scale=Math.max(1,...bins);
  return <details><summary>Analyze project data</summary><Flex direction="column" gap="2" py="2">
    <TextField.Root aria-label="Project CSV or JSON" placeholder="Choose a CSV or JSON file" list="research-datasets" value={path} onChange={e=>setPath(e.target.value)}/><datalist id="research-datasets">{files.filter(f=>/\.(json|csv)$/i.test(f)).map(f=><option key={f} value={f}/>)}</datalist>
    <Button size="1" disabled={busy||!(/\.(json|csv)$/i.test(path))} onClick={()=>void load()}>Load data</Button>
    {problem&&<Text role="alert" color="red">{problem}</Text>}{data&&<>
      <Text size="2">{data.rows.length} rows · {data.columns.length} columns · read {new Date(data.read).toLocaleString()}</Text>
      <Text size="1" style={{overflowWrap:'anywhere'}}>Source · {data.path} · {data.version}</Text>
      <Choice label="Measure" value={column} onChange={setColumn} items={data.columns.map((c,i)=>[String(i),c||'Column '+(i+1)])}/>
      <Text size="2">{values.length} numeric values · {raw.length-values.length} blank or nonnumeric</Text>
      {!!values.length&&<><Text size="2">Mean {(values.reduce((a,b)=>a+b,0)/values.length).toLocaleString()} · Range {min.toLocaleString()} to {max.toLocaleString()}</Text>
      <figure style={{margin:0}}><figcaption>{data.columns[Number(column)]} distribution · rows per interval</figcaption>
      {bins.map((n,i)=><Flex key={i} gap="2" align="center"><Text size="1">{(min+(max-min)*i/bins.length).toPrecision(3)} – {(min+(max-min)*(i+1)/bins.length).toPrecision(3)}</Text><meter aria-label={'Rows in interval '+(i+1)} min={0} max={scale} value={n}/><Text size="1">{n}</Text></Flex>)}</figure></>}
      <details><summary>Preview first {Math.min(20,data.rows.length)} rows</summary><div style={{overflowX:'auto'}}><Table.Root><Table.Header><Table.Row>{data.columns.map((c,i)=><Table.ColumnHeaderCell key={i}>{c}</Table.ColumnHeaderCell>)}</Table.Row></Table.Header>
      <Table.Body>{data.rows.slice(0,20).map((r,i)=><Table.Row key={i}>{r.map((v,j)=><Table.Cell key={j}>{v}</Table.Cell>)}</Table.Row>)}</Table.Body></Table.Root></div></details>
    </>}</Flex></details>
}
