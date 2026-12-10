import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { lstatSync, realpathSync } from "node:fs";
import { service } from './native-mail.mjs';

export function currentRootGrant(grant: {path: string;device: string;inode: string} | undefined) {
  if (!grant) return false;
  try {
    const info = lstatSync(grant.path,{bigint:true});
    return info.isDirectory() && realpathSync(grant.path) === grant.path
      && String(info.dev) === grant.device && String(info.ino) === grant.inode;
  } catch { return false; }
}

function reserved(segment: string) {
  const name = segment.toLowerCase();
  return [".git", ".pi", ".secrets", ".elivo-secrets", ".credentials", ".ssh", ".aws", ".gnupg", ".npmrc", ".netrc", "node_modules",
    "auth.json", "credentials.json", ".credentials.json", "credentials.db"].includes(name)
    || /^\.env(?:\.|$)/.test(name) || /\.(?:key|pem|pfx|p12)$/.test(name);
}

function checkPath(root: string, input: string, tool: string, access: string): boolean | "missing" {
  if (!["read", "write", "edit"].includes(tool) || !input || input.includes("\0") || /^(?:~|@|file:\/\/)/.test(input) || /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/.test(input)) return false;
  if (access === "review" && tool !== "read") return false;
  const rel = relative(root, resolve(root, input));
  const parts = rel.split(sep);
  if (!rel || isAbsolute(rel) || parts.includes("..") || parts.some(reserved)) return false;
  if (access === "fixture" && !(rel === "calendar.mjs" || rel === "calendar.test.mjs" && tool === "read")) return false;
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = resolve(current, part);
    try {
      const item = lstatSync(current);
      if (item.isSymbolicLink()) return false;
      if (index === parts.length - 1) return item.isFile() && item.nlink === 1;
      if (!item.isDirectory()) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
      return tool === "write" ? true : "missing";
    }
  }
  return false;
}

export function authorizePath(root: string, input: string, tool: string, access: string) {
  return checkPath(root, input, tool, access) === true;
}

function isProjectDirectory(root: string, path: string) {
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel.split(sep).some(part => part === ".." || reserved(part))) return false;
  try { return realpathSync(path) === path && lstatSync(path).isDirectory(); }
  catch { return false; }
}

function isDiscoveredSkillFile(pi, target: string) {
  return pi.getCommands().some(command => {
    if (command.source !== "skill" || !command.sourceInfo?.path) return false;
    const manifest = resolve(command.sourceInfo.path);
    const folder = dirname(manifest);
    if (target !== manifest && basename(manifest) !== "SKILL.md") return false;
    return authorizePath(folder, target, "read", "review");
  });
}

const nativeMcpResourceTools = new Set(["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"]);

export default function guard(pi) {
  const root = realpathSync(process.cwd());
  const access = process.env.TILLER_TOOL_ACCESS || "fixture";
  const state = process.env.TILLER_PRIVATE_STATE;
  const workingCopy = state && (root === resolve(state, "fixture") || root.startsWith(resolve(state, "runs") + sep));
  function check({ toolName, input }) {
    if (process.env.TILLER_NATIVE_SESSION_DIR && globalThis[Symbol.for("tiller.native.owner")]?.tools?.has(toolName)) return;
    if (process.env.TILLER_CHAT_TOOLS && ["tiller_list_chats", "tiller_ask_chat","tiller_reply_peer", "tiller_start_task", "tiller_background_check","tiller_task_status","tiller_stop_task", "tiller_ask_user", "tiller_watch_file", "tiller_read_memory","tiller_save_memory", "tiller_pace_loop","tiller_spawn_agent","tiller_list_cluster","tiller_draft_outbound"].includes(toolName)) return;
    if (process.env.TILLER_ALLOW_MCP && toolName.startsWith("mcp__")) return;
    if (process.env.TILLER_NATIVE_MCP && nativeMcpResourceTools.has(toolName)) return;
    if (toolName.startsWith("mcp__")) return { block:true, reason:"Grant this tool to the open project in Connectors. Tiller requires an approval for the exact arguments." };
    if (process.env.TILLER_NATIVE_TOOL_SEARCH && toolName === "tool_search") return;
    const path = typeof input.path === "string" ? input.path : toolName === "ls" ? "." : undefined;
    if (path === undefined) {
      return { block: true, reason: "This file tool requires a path." };
    }
    const target = resolve(root, path);
    if (state && !workingCopy && (target === state || target.startsWith(state + sep))) {
      return { block: true, reason: "Tiller's private state is outside the permissions for this run." };
    }
    if (toolName === "ls" && (access === "project" || access === "review") && isProjectDirectory(root, target)) return;
    if (toolName === "read" && access !== "fixture" && isDiscoveredSkillFile(pi, target)) return;
    const permission = access !== "unscoped" && checkPath(root, path, toolName === "grep" ? "read" : toolName, access);
    if (permission === "missing") return { block:true, missing:true, reason:"The requested file does not exist in the working directory." };
    if (!permission) {
      return { block: true, reason: "Path or tool is outside the permissions for this run." };
    }
  }
  function recordDenial(event,result){
    if(result?.block && !result.missing && process.env.TILLER_NATIVE_SESSION_DIR){
      pi.appendEntry("tiller.permission-denied",{tool:event.toolName,call:event.toolCallId,reason:result.reason});
    }
    return result;
  }
  pi.on("tool_call", (event,ctx)=>{
    const result=check(event);
    const lease=globalThis[Symbol.for("tiller.native.owner")];
    const path=typeof event.input.path==='string'?event.input.path:undefined;
    if (result?.block && lease && ctx && path && ['project','review'].includes(access)
      && ['read','ls','grep','write','edit'].includes(event.toolName)) {
      const target=resolve(root,path);
      const rel=relative(root,target);
      const outside=rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel);
      const privateTarget=state && (target===state||target.startsWith(state+sep));
      const edit=event.toolName==='write'||event.toolName==='edit';
      if(outside&&!privateTarget&&(!edit||access==='project')){
        return service(lease,ctx.sessionManager.getSessionId(),ctx.sessionManager.getLeafId(),
          edit?'check_effect':'read_path_root',{path:target,tool:event.toolName},'path-root:'+event.toolCallId)
          .then(({root:grant})=>{
            if(currentRootGrant(grant)){
              if(event.toolName==='ls' && isProjectDirectory(grant.path,target))return;
              const permission=checkPath(grant.path,target,event.toolName==='grep'?'read':event.toolName,edit?'project':'review');
              if(permission===true)return;
              if(permission==='missing')return {block:true,reason:'The requested file does not exist in the granted folder.'};
            }
            return recordDenial(event,result);
          },error=>recordDenial(event,{block:true,reason:error.message}));
      }
    }
    return recordDenial(event,result);
  });
  const lease = globalThis[Symbol.for("tiller.native.owner")];
  if (lease) lease.pathGuardReady = true;
}
