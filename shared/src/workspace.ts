import type { ErrorCode } from './errors';

/** The built-in, read-only NovaTel workspace. Requests without a workspace header use it. */
export const DEMO_WORKSPACE_ID = 'novatel';

/** Carries `<workspaceId>.<ownerKey>`. The key is the only credential, so it never goes in a URL the server sees. */
export const WORKSPACE_HEADER = 'x-debrief-workspace';
/** The uploaded file's name, URI-encoded. */
export const FILENAME_HEADER = 'x-debrief-filename';

export const WORKSPACE_LIMITS = {
  maxDocuments: 10,
  maxFileBytes: 2 * 1024 * 1024,
  /** Extracted text across all documents, about 100,000 tokens. */
  maxTextChars: 400_000,
  maxPdfPages: 300,
  maxNameChars: 40,
  /** Days without use after which a workspace and everything in it is deleted. */
  expiryDays: 14,
} as const;

/** `answers` holds what the owner wrote for questions the other documents didn't cover. */
export type DocumentKind = 'pdf' | 'markdown' | 'text' | 'web' | 'answers';
export type DocumentStatus = 'processing' | 'ready' | 'failed';
export type DocumentStage = 'reading' | 'indexing';

export interface DocumentDto {
  documentId: string;
  name: string;
  kind: DocumentKind;
  url: string | null;
  status: DocumentStatus;
  /** What is happening while `status` is 'processing'. */
  stage: DocumentStage | null;
  error: { code: ErrorCode; detail?: string } | null;
  chars: number;
  passages: number;
  createdAt: string;
}

/** A caller's question for the team, usually one the documents couldn't answer. */
export interface MessageDto {
  messageId: string;
  callId: string | null;
  question: string;
  contact: string | null;
  createdAt: string;
}

export interface WorkspaceDto {
  workspaceId: string;
  name: string;
  createdAt: string;
  expiresAt: string;
  documents: DocumentDto[];
  /**
   * How the agent reads the documents: `whole` puts all of them in the prompt, `search` looks passages up
   * for each question, and `keyword` is `search` without the vector half (its quota ran out).
   */
  reading: 'empty' | 'whole' | 'search' | 'keyword';
  textChars: number;
  messages: MessageDto[];
  /** Questions waiting for the owner's answer. */
  openGaps: number;
}

export interface CreateWorkspaceResponse {
  /** Shown once. The server keeps only a hash. */
  ownerKey: string;
  workspace: WorkspaceDto;
}

/** Where a reply came from. */
export interface SourceRef {
  passageId: string;
  documentId: string;
  documentName: string;
  /** Heading or page, when the document has one. */
  label: string | null;
  /** Null once the document has been deleted. */
  text: string | null;
}

/**
 * How a reply relates to the documents: `sourced` from a passage, `unknown` when they don't say, or `chat`
 * for greetings and small talk, which state no facts.
 */
export type Grounding = 'sourced' | 'unknown' | 'chat';

/** Workspace names are spoken aloud and placed in the prompt, so only plain name characters are kept. */
export function cleanWorkspaceName(raw: unknown): string {
  return String(raw ?? '')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N} &'’.,-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, WORKSPACE_LIMITS.maxNameChars)
    .trim();
}
