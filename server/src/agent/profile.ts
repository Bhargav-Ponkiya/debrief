import type { Store, StoredWorkspace } from '../db/store';
import { AppError } from '../lib/errors';
import type { Logger } from '../lib/logger';
import type { EmbeddingPort } from '../providers/embeddings';
import { Knowledge } from './knowledge';
import { DEMO_PROFILE, workspaceProfile, type AgentProfile } from './prompt';

/** The agent of a workspace with its documents as they are now; null means the NovaTel demo. */
export async function loadProfile(store: Store, embeddings: EmbeddingPort, log: Logger, ws: StoredWorkspace | null): Promise<AgentProfile> {
  if (!ws) return DEMO_PROFILE;
  const knowledge = await Knowledge.load(store, ws, embeddings, log.child({ mod: 'knowledge', workspaceId: ws.workspaceId }));
  if (!knowledge.passages.length) throw new AppError('WORKSPACE_EMPTY', undefined, 409);
  return workspaceProfile(ws.name, knowledge);
}
