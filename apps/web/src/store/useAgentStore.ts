import { create } from 'zustand';
import type { AgentStoreState } from './types.js';
import { createChatSlice } from './slices/createChatSlice.js';
import { createWorkspaceSlice } from './slices/createWorkspaceSlice.js';
import { createSettingsSlice } from './slices/createSettingsSlice.js';
import { createAuthSlice } from './slices/createAuthSlice.js';
import { createMemorySlice } from './slices/createMemorySlice.js';
import { createAutomationSlice } from './slices/createAutomationSlice.js';

export const useAgentStore = create<AgentStoreState>()((...a) => ({
  ...createChatSlice(...a),
  ...createWorkspaceSlice(...a),
  ...createSettingsSlice(...a),
  ...createAuthSlice(...a),
  ...createMemorySlice(...a),
  ...createAutomationSlice(...a),
}));

export { useShallow } from 'zustand/react/shallow';
export * from './types.js';
export * from './utils.js';
