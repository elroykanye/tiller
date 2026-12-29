// Check the private staging root before any pinned Pi source is changed.
import {spawnSync} from 'node:child_process';
import {lstat, realpath} from 'node:fs/promises';
import {isAbsolute, join, resolve} from 'node:path';

const windowsAclCheck = String.raw`
$ErrorActionPreference = 'Stop'
try {
$step = 'read-path'
$path = [Console]::In.ReadLine()
$step = 'current-user'
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$step = 'get-acl'
$acl = [System.IO.Directory]::GetAccessControl($path)
$step = 'get-owner'
$owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier])
$step = 'get-rules'
$rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
if (!$owner.Equals($user)) { exit 11 }
if (!$acl.AreAccessRulesProtected) { exit 12 }
if ($rules.Count -ne 1) { exit 13 }
$rule = $rules[0]
if (!$rule.IdentityReference.Equals($user)) { exit 14 }
if ($rule.IsInherited) { exit 15 }
if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { exit 16 }
if ($rule.FileSystemRights -ne [System.Security.AccessControl.FileSystemRights]::FullControl) { exit 17 }
if ([int]$rule.InheritanceFlags -ne 3) { exit 18 }
if ([int]$rule.PropagationFlags -ne 0) { exit 19 }
} catch {
  [Console]::Out.WriteLine(('TILLER_ACL_EXCEPTION:{0}:{1}' -f $step, $_.Exception.GetType().Name))
  exit 20
}
`;

export async function verifyStage(input) {
  if (!input) throw new Error('An isolated npm staging directory is required');
  const stage = resolve(input);
  const info = await lstat(stage);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Pi staging directory must be private and owned');
  if (process.platform === 'win32') {
    const root = process.env.SystemRoot;
    if (!root || !isAbsolute(root)) throw new Error('Cannot verify the Pi staging directory ACL');
    const powershell = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const encoded = Buffer.from(windowsAclCheck, 'utf16le').toString('base64');
    const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      input: stage + '\n', encoding: 'utf8', timeout: 10000, windowsHide: true,
    });
    if (result.error || result.status !== 0) {
      const exception = result.stdout?.match(/TILLER_ACL_EXCEPTION:([a-z-]+):([A-Za-z0-9]+)/);
      const detail = exception ? `${exception[1]}-${exception[2]}` : result.error?.code ?? result.status ?? 'unknown';
      throw new Error(`Pi staging directory must be private and owned (ACL check ${detail})`);
    }
  } else if ((info.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && info.uid !== process.getuid())) {
    throw new Error('Pi staging directory must be private and owned');
  }
  return {stage, realStage: await realpath(stage)};
}
