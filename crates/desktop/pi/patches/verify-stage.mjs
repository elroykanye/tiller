// Check the private staging root before any pinned Pi source is changed.
import {spawnSync} from 'node:child_process';
import {lstat, realpath} from 'node:fs/promises';
import {isAbsolute, join, resolve} from 'node:path';

const windowsAclCheck = String.raw`
$ErrorActionPreference = 'Stop'
$path = [Console]::In.ReadLine()
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = Get-Acl -LiteralPath $path
$owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier])
$rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
if (!$owner.Equals($user) -or !$acl.AreAccessRulesProtected -or $rules.Count -ne 1) { exit 1 }
$rule = $rules[0]
if (!$rule.IdentityReference.Equals($user) -or $rule.IsInherited -or
    $rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow -or
    $rule.FileSystemRights -ne [System.Security.AccessControl.FileSystemRights]::FullControl -or
    [int]$rule.InheritanceFlags -ne 3 -or [int]$rule.PropagationFlags -ne 0) { exit 1 }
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
    if (result.error || result.status !== 0) throw new Error('Pi staging directory must be private and owned');
  } else if ((info.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && info.uid !== process.getuid())) {
    throw new Error('Pi staging directory must be private and owned');
  }
  return {stage, realStage: await realpath(stage)};
}
