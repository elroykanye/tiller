// The local runner's HTTP API as the app sees it: the request helper and the shapes its routes return.

/** "GPT" or "Claude" for the two subscriptions; every other provider by Pi's own id. */
export type Provider = string;
export type Mode = 'Build' | 'Plan' | 'Review';
export type DeliveryMode = 'direct' | 'review' | 'automatic';
export type ProjectRouting = { switch_on_limit:boolean; token_budget?:number };
export type VersionReservation = {id:string;version:string;ticket:string;reserved_at_ms:number;released_at_ms?:number};
type ProjectRoot = {id:string;path:string;read:boolean;edit:boolean;command:boolean};
export type Project = { version_reservations?:VersionReservation[]; id: string; name: string; root: string; extra_roots?:ProjectRoot[]; check: string; verification_setup?:string; verification_runtimes?:Record<string,string>; backup_folder?:string; archived?: boolean; run_limit?:number; routing?:ProjectRouting };
export type TokenContext = {
  model:string;provider:string;context_window:number|null;context_tokens:number|null;resumed:boolean;compactions:number;
  stage?:Mode;
  worker_reused?:boolean;
  capture_id?:string;
  turn_usage?:{input:number;output:number;cacheRead:number;cacheWrite:number}|null;
};
export type ReviewedReference = {path:string;start_line:number|null;end_line:number|null;version:string;image?:boolean};
export type IntegrationReference = {integration:string;record_id:string;preview:string;version:string};
export type ProjectReference = string | ReviewedReference | IntegrationReference;
const integrationNames:Record<string,string>={github:'GitHub',slack:'Slack',jira:'Jira',gmail:'Gmail',calendar:'Calendar',linear:'Linear',figma:'Figma',confluence:'Confluence',bitbucket:'Bitbucket'};
export function isIntegrationReference(value:unknown):value is IntegrationReference {
  return !!value&&typeof value==='object'&&'integration' in value&&typeof value.integration==='string'
    &&Object.hasOwn(integrationNames,value.integration)&&'record_id' in value&&typeof value.record_id==='string'
    &&'preview' in value&&typeof value.preview==='string'&&'version' in value&&typeof value.version==='string';
}
export function referencePath(reference:ProjectReference){
  return typeof reference==='string'?reference:isIntegrationReference(reference)?reference.record_id:reference.path;
}
export function referenceLabel(reference:ProjectReference){
  if(isIntegrationReference(reference))return `${integrationNames[reference.integration]} · ${reference.record_id}`;
  const path=referencePath(reference);
  return typeof reference==='string'||reference.start_line===null?path:path+' · '+reference.start_line+'–'+reference.end_line;
}
export function isProjectReference(value:unknown):value is ProjectReference{
  return typeof value==='string'||isIntegrationReference(value)||(!!value&&typeof value==='object'
    &&'path' in value&&typeof value.path==='string'&&'version' in value&&typeof value.version==='string'
    &&(!('image' in value)||typeof value.image==='boolean')
    &&'start_line' in value&&(value.start_line===null||typeof value.start_line==='number')
    &&'end_line' in value&&(value.end_line===null||typeof value.end_line==='number'));
}
export type SessionExchange = {id:string;notify_when_idle?:boolean;idle_notice_at_ms?:number;run_id?:string;run_event?:number;incoming:boolean;status:'held'|'queued'|'pending'|'replied'|'failed';reply?:string|null;question:string;peer_title:string;peer_model:Provider;sent_at_ms?:number;answered_at_ms?:number};
export type Message = { /** The turn's steps as the engine saved them (thinking, tools); see app/ui/steps.tsx. */ steps?: unknown; idle_for_exchange?:string; speaker: string; text: string; run_id?: string; related_chat?:string; exchange?:SessionExchange; task_offer?:{goal:string;model:Provider}; references?: ProjectReference[]; reference_context?:string; saved?: boolean; request_id?:string;context_usage?:TokenContext };
export type SessionRole = 'Independent' | 'Manager' | 'Lane';
export type Chat = {mode?:'allow_all'|'allow_edits'|'ask_edits'|'plan_first';agent_parent?:string;agent_kind?:string; role?:SessionRole;created_at_ms?:number; id: string; project_id?: string | null; title: string; model: Provider; /** Pi's model id the chat runs on; null for Pi's default on its provider. */ model_id?: string | null; busy: boolean; messages: Message[]; pinned?: boolean; archived?: boolean; retry_message?:number; pending_attempt?: { dispatch_id: string; local_cleanup_verified?: boolean } | null; imported_interruption?:string|null; context_seed?:boolean; branch?: {chat_id:string;message_count:number} };
export type RunToolActivity = {
  tool: string; model: Provider; path?: string | null; offset?: number | null; limit?: number | null;
  started_at_ms?: number | null; finished_at_ms?: number | null; duration_ms?: number | null; failed?: boolean | null;
};
export type ReviewReceipt = {criteria?:string;session_id:string;provider:string;head?:string|null;patch_sha256:string;finished_at_ms:number;verdict:string;findings:string};
export type Run = {assigned_by?:string; test_command?:string; verification_plan?:{setup:string;test:string;runtimes?:Record<string,string>}; routing_tokens?:number; fallback_from?:Provider; id: string; chat_id: string; project_id?: string | null; workspace_root?:string; goal: string; model: Provider; mode?: Mode; base_revision?: string; status: string; queue_order?:number; evidence?:unknown; events: string[]; tool_activity?: Record<number,RunToolActivity>; checks: string; before: string; after: string; patch?: string; accepting_input?: boolean; review_pending?: boolean; instructions?: string[]; plan?: string; source_plan?: string; model_review?: string;review_receipt?:ReviewReceipt;earlier_reviews?:ReviewReceipt[];context_usage?:TokenContext[];reviewed_input?:string;delivery?:DeliveryMode;delivery_files?:Record<string,string>;verified_files?:string[] };
export type Workspace = { chats: Chat[]; runs: Run[]; projects: Project[] };
export type ConnectionStatus = { gpt: boolean; claude: boolean; problems?:Partial<Record<Provider,string|null>> };
export type Login = { pending?: boolean; connected?: boolean; url?: string; error?: string };
export type View = 'Run' | 'Plan' | 'Changes' | 'Checks' | 'Context';

export async function request<T>(path: string, data?: object, headers?: Record<string,string>, signal?:AbortSignal): Promise<T> {
  const response = await fetch('/api/'+path, {
    cache:'no-store',
    signal,
    ...(data === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)}),
  });
  const result = await response.json().catch(()=>({}));
  if (!response.ok) throw new Error(result.error || `Local runner returned HTTP ${response.status}.`);
  return result as T;
}
