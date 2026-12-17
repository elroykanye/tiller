import {hide} from './percent.mjs';
const secret=/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|\b(?:Bearer\s+[a-z0-9._~+/-]{16,}|(?:gh[pousr]_|github_pat_|sk-(?:ant-|proj-)?|xox[bpa]-|GOCSPX-|ya29\.)[\w.-]{8,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{12,}\.[\w.-]+)|(?:api[_-]?key|client_secret|refresh_token|access_token|password)\s*["']?\s*[:=]\s*["']?[^\s"',}]{8,}/gi;
export const clean=s=>hide(s,secret,()=>'[redacted]');
