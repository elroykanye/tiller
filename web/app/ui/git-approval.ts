export function isGitApproval(tool?: string): boolean {
  return tool === 'git_stage' || tool === 'git_commit';
}

export function gitApprovalTitle(tool?: string): string {
  return tool === 'git_stage' ? 'Stage files with Git?' : 'Create a Git commit?';
}
