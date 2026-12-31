import type { TranslationDictionary } from '../../types.js';
import { common } from './common.js';
import { layout } from './layout.js';
import { sidebar } from './sidebar.js';
import { chat } from './chat.js';
import { orchestrator } from './orchestrator.js';
import { settings } from './settings.js';
import { models } from './models.js';
import { mcp } from './mcp.js';
import { memory } from './memory.js';
import { editor } from './editor.js';
import { notifications } from './notifications.js';
import { automations } from './automations.js';

const zhCnMessages: TranslationDictionary = {
  common,
  layout,
  sidebar,
  chat,
  orchestrator,
  settings,
  models,
  mcp,
  memory,
  editor,
  notifications,
  automations,
};

export default zhCnMessages;
