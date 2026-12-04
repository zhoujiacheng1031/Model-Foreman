export interface WorkspaceFileRequest { workspace: string; runId?: string; path: string }
export interface WorkspaceFileEntry { name: string; path: string; kind: 'directory' | 'file' | 'symlink' }
export interface WorkspaceDirectory { path: string; entries: WorkspaceFileEntry[]; truncated: boolean }
export interface WorkspaceFilePreview { path: string; text: string; bytes: number; binary: boolean; truncated: boolean }
