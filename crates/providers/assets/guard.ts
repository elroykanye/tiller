import { isAbsolute, relative, resolve, sep } from "node:path";
import { lstatSync, realpathSync } from "node:fs";

function reserved(segment: string) {
  const name = segment.toLowerCase();
  return [".git", ".pi", ".secrets", ".ssh", ".aws", ".gnupg", ".npmrc", ".netrc", "node_modules"].includes(name)
    || /^\.env(?:\.|$)/.test(name) || /\.(?:key|pem|pfx|p12)$/.test(name);
}

export function authorizePath(root: string, input: string, tool: string, access: string) {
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
      return tool === "write" && (error as NodeJS.ErrnoException).code === "ENOENT";
    }
  }
  return false;
}

export default function guard(pi) {
  const root = realpathSync(process.cwd());
  const access = process.env.TILLER_TOOL_ACCESS || "fixture";
  const state = process.env.TILLER_PRIVATE_STATE;
  const workingCopy = state && (root === resolve(state, "fixture") || root.startsWith(resolve(state, "runs") + sep));
  pi.on("tool_call", ({ toolName, input }) => {
    if (process.env.TILLER_ALLOW_MCP && toolName.startsWith("mcp__")) return;
    if (typeof input.path !== "string") {
      return { block: true, reason: "This file tool requires a path." };
    }
    const target = resolve(root, input.path);
    if (state && !workingCopy && (target === state || target.startsWith(state + sep))) {
      return { block: true, reason: "Tiller's private state is outside the permissions for this run." };
    }
    if (!authorizePath(root, input.path, toolName, access)) {
      return { block: true, reason: "Path or tool is outside the permissions for this run." };
    }
  });
}
