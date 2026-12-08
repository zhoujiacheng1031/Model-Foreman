export interface GitReference {
  name: string
  fullName: string
  hash: string
  kind: 'branch' | 'remote' | 'tag'
}
export interface GitCommit {
  hash: string
  parents: string[]
  subject: string
  author: string
  authorEmail: string
  authoredAt: string
  committer: string
  committerEmail: string
  committedAt: string
  refs: GitReference[]
}
export interface GitHistoryRequest extends GitWorkspaceRequest {
  ref?: string
  limit?: number
}
export interface GitHistory {
  connected: boolean
  head: string
  branch: string
  commits: GitCommit[]
  refs: GitReference[]
  hasMore: boolean
  limit: number
}
export interface GitCommitRequest extends GitWorkspaceRequest {
  hash: string
}
export interface GitChangedFile {
  path: string
  oldPath?: string
  status: string
  additions: number
  deletions: number
  binary: boolean
}
export interface GitCommitDetails {
  commit: GitCommit
  message: string
  files: GitChangedFile[]
  comparisonParent?: string
}
export type GitChangeSection = 'staged' | 'unstaged' | 'untracked' | 'conflict'
export interface GitLocalFile extends GitChangedFile {
  section: GitChangeSection
}
export interface GitWorkspaceRequest {
  workspace: string
  runId?: string
}
export interface GitLocalChanges {
  connected: boolean
  branch: string
  head: string
  files: GitLocalFile[]
  truncated: boolean
}
export interface GitCommitPatchRequest extends GitCommitRequest {
  path: string
}
export interface GitLocalPatchRequest extends GitWorkspaceRequest {
  path: string
  section: GitChangeSection
}
