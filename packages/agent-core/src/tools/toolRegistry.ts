import { BaseTool, type ToolExecutionContext } from './baseTool.js';
import { ReadFileTool } from './readFile.js';
import { WriteFileTool } from './writeFile.js';
import { ReplaceFileContentTool } from './replaceFileContent.js';
import { ListFilesTool } from './listFiles.js';
import { SearchFilesTool } from './searchFiles.js';
import { ExecuteCommandTool } from './executeCommand.js';
import { UseSkillTool } from './useSkill.js';
import { InvokeSubagentTool } from './invokeSubagent.js';
import { SendMessageTool } from './sendMessage.js';
import { ManageSubagentsTool } from './manageSubagents.js';
import { DefineSubagentTool } from './defineSubagent.js';
import { AskQuestionTool } from './askQuestion.js';
import { ContrastiveProbeTool } from './contrastiveProbe.js';
import { ScheduleTool } from './schedule.js';
import { SwarmTool } from './swarm.js';
import { SwarmWaitTool } from './swarmWait.js';
import { MemorySearchTool } from './memorySearch.js';
import { MemorySaveTool } from './memorySave.js';
import { MemoryForgetTool } from './memoryForget.js';
import {
  normalizeToolArguments,
  resolveCanonicalToolName,
} from './toolAdapter.js';
import type { SkillRegistry } from '../skills/skillRegistry.js';
import type { ToolDefinition, ToolResult } from '@harni/types';

export class ToolRegistry {
  private tools = new Map<string, BaseTool<unknown>>();
  private skillRegistry?: SkillRegistry;

  constructor(registerDefaults = true, skillRegistry?: SkillRegistry) {
    this.skillRegistry = skillRegistry;
    if (registerDefaults) {
      this.registerDefaultTools();
    }
  }

  public setSkillRegistry(skillRegistry: SkillRegistry): void {
    this.skillRegistry = skillRegistry;
    this.register(new UseSkillTool(skillRegistry));
  }

  public register(tool: BaseTool<unknown>): void {
    this.tools.set(tool.name, tool);
  }

  public resolveToolName(name: string): string {
    const canonical = resolveCanonicalToolName(name);
    if (this.tools.has(canonical)) return canonical;
    if (this.tools.has(name)) return name;
    return canonical;
  }

  public getTool(name: string): BaseTool<unknown> | undefined {
    return this.tools.get(name) ?? this.tools.get(resolveCanonicalToolName(name));
  }

  public getAllTools(): BaseTool<unknown>[] {
    return Array.from(this.tools.values());
  }

  public getDefinitions(): ToolDefinition[] {
    return Array.from(this.tools.values()).map((tool) => tool.getDefinition());
  }

  public async executeTool(
    name: string,
    params: Record<string, unknown>,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    const tool = this.getTool(name);
    if (!tool) {
      return {
        toolCallId: '',
        isError: true,
        output: `Unknown tool: '${name}'. Available tools: ${Array.from(this.tools.keys()).join(', ')}`,
      };
    }

    const normalizedParams = normalizeToolArguments(name, params);
    return await tool.execute(normalizedParams, context);
  }

  private registerDefaultTools(): void {
    this.register(new ReadFileTool());
    this.register(new WriteFileTool());
    this.register(new ReplaceFileContentTool());
    this.register(new ListFilesTool());
    this.register(new SearchFilesTool());
    this.register(new ExecuteCommandTool());
    this.register(new InvokeSubagentTool());
    this.register(new SendMessageTool());
    this.register(new ManageSubagentsTool());
    this.register(new DefineSubagentTool());
    this.register(new AskQuestionTool());
    this.register(new ContrastiveProbeTool());
    this.register(new ScheduleTool());
    this.register(new SwarmTool());
    this.register(new SwarmWaitTool());
    this.register(new MemorySearchTool());
    this.register(new MemorySaveTool());
    this.register(new MemoryForgetTool());
    if (this.skillRegistry) {
      this.register(new UseSkillTool(this.skillRegistry));
    }
  }
}
