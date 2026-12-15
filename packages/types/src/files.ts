/**
 * File tree item types
 */
export type FileNodeType = 'file' | 'directory';

/**
 * File tree node representation for File Explorer
 */
export interface FileNode {
  name: string;
  path: string;
  type: FileNodeType;
  size?: number;
  lastModified?: number;
  children?: FileNode[];
}

/**
 * Single diff hunk structure
 */
export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

/**
 * File Diff payload for Monaco Diff Editor
 */
export interface FileDiff {
  path: string;
  originalContent: string;
  newContent: string;
  isNewFile?: boolean;
  isDeleted?: boolean;
  hunks?: DiffHunk[];
}

/**
 * Workspace metadata
 */
export interface WorkspaceInfo {
  rootPath: string;
  totalFiles: number;
  isGitRepo: boolean;
  branch?: string;
}

/**
 * Single file syntax or linter diagnostic issue
 */
export interface FileDiagnostic {
  line: number;
  column: number;
  message: string;
  severity: 'error' | 'warning';
  source: 'syntax' | 'tsc' | 'eslint' | 'json';
  code?: string | number;
}

/**
 * File diagnostics result bundle
 */
export interface FileDiagnosticsResult {
  path: string;
  hasErrors: boolean;
  diagnostics: FileDiagnostic[];
  formattedOutput?: string;
}

/**
 * Git Checkpoint / Snapshot metadata
 */
export interface CheckpointInfo {
  id: string;
  sessionId: string;
  taskId?: string;
  createdAt: number;
  description: string;
  commitHash: string;
  isWorktree: boolean;
  worktreeBranch?: string;
  worktreePath?: string;
  filesCount?: number;
  filesModified?: string[];
  stashRef?: string;
}

/**
 * Git Worktree status information
 */
export interface WorktreeStatusInfo {
  sessionId: string;
  isWorktree: boolean;
  worktreePath?: string;
  branch?: string;
  merged?: boolean;
  discarded?: boolean;
  baseCommit?: string;
}

/**
 * Single Git branch metadata
 */
export interface GitBranchInfo {
  name: string;
  current: boolean;
  commit?: string;
}

/**
 * Response payload for listing Git branches
 */
export interface GitBranchesResponse {
  isGitRepo: boolean;
  currentBranch: string;
  branches: GitBranchInfo[];
}

/**
 * Result payload for switching or creating a Git branch
 */
export interface GitBranchSwitchResult {
  success: boolean;
  currentBranch: string;
  message: string;
  branches?: GitBranchInfo[];
}

export type GitChangedFileStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked';

export interface GitChangedFileItem {
  path: string;
  status: GitChangedFileStatus;
  additions: number;
  deletions: number;
}

export interface GitWorkingTreeChangesResponse {
  isGitRepo: boolean;
  files: GitChangedFileItem[];
  totalAdditions: number;
  totalDeletions: number;
}

export interface GitFileRevertResult {
  success: boolean;
  path: string;
  message: string;
}

/**
 * Unified Worktree target metadata for DiffReviewPanel and delivery APIs
 */
export interface WorktreeTargetInfo {
  id: string;
  kind: 'session' | 'swarm';
  label: string;
  sessionId: string;
  subagentId?: string;
  branch: string;
  worktreePath: string;
}

/**
 * Parameters for creating a Pull Request from an isolated worktree
 */
export interface CreatePullRequestParams {
  workspaceRoot: string;
  branch?: string;
  baseBranch?: string;
  title?: string;
  body?: string;
  draft?: boolean;
}

/**
 * Result payload of creating a Pull Request from an isolated worktree
 */
export interface CreatePullRequestResult {
  success: boolean;
  url?: string;
  branch?: string;
  message: string;
  missingGhCli?: boolean;
}


