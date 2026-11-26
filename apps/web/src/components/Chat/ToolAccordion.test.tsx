import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ChatMessage } from '@harni/types';
import { ToolAccordion } from './ToolAccordion.js';

describe('ToolAccordion Memory Tool Recognition', () => {
  it('renders Brain icon for MemorySearchTool summary without msg.name', () => {
    const msg: ChatMessage = {
      id: 'tool_mem_search',
      role: 'tool',
      content: '',
      timestamp: Date.now(),
      toolResult: {
        output: '[]',
        summary: 'Found 3 memory item(s) for "sqlite"',
      },
    };

    const { container } = render(<ToolAccordion msg={msg} />);
    expect(screen.getByText('Found 3 memory item(s) for "sqlite"')).toBeInTheDocument();
    const brainSvg = container.querySelector('svg.lucide-brain');
    expect(brainSvg).not.toBeNull();
    expect(brainSvg?.classList.contains('text-ag-primary')).toBe(true);
  });

  it('renders Brain icon for MemorySaveTool summaries', () => {
    const msgCreated: ChatMessage = {
      id: 'tool_mem_save_1',
      role: 'tool',
      content: '',
      timestamp: Date.now(),
      toolResult: {
        output: '{}',
        summary: 'Memory created: Strict ESM imports',
      },
    };
    const { container: c1 } = render(<ToolAccordion msg={msgCreated} />);
    const brain1 = c1.querySelector('svg.lucide-brain');
    expect(brain1).not.toBeNull();
    expect(brain1?.classList.contains('text-emerald-600')).toBe(true);

    const msgUpdated: ChatMessage = {
      id: 'tool_mem_save_2',
      role: 'tool',
      content: '',
      timestamp: Date.now(),
      toolResult: {
        output: '{}',
        summary: 'Memory updated: Strict ESM imports',
      },
    };
    const { container: c2 } = render(<ToolAccordion msg={msgUpdated} />);
    const brain2 = c2.querySelector('svg.lucide-brain');
    expect(brain2).not.toBeNull();
    expect(brain2?.classList.contains('text-emerald-600')).toBe(true);
  });

  it('renders Brain icon for MemoryForgetTool summaries and msg.name fallback', () => {
    const msgDeleted: ChatMessage = {
      id: 'tool_mem_forget_1',
      role: 'tool',
      content: '',
      timestamp: Date.now(),
      toolResult: {
        output: 'ok',
        summary: 'Deleted memory mem_123',
      },
    };
    const { container: c1 } = render(<ToolAccordion msg={msgDeleted} />);
    const brain1 = c1.querySelector('svg.lucide-brain');
    expect(brain1).not.toBeNull();
    expect(brain1?.classList.contains('text-amber-600')).toBe(true);

    const msgCandidate: ChatMessage = {
      id: 'tool_mem_forget_2',
      role: 'tool',
      name: 'memory_forget',
      content: '',
      timestamp: Date.now(),
      toolResult: {
        output: 'candidates',
        summary: 'Listed 2 candidate(s)',
      },
    };
    const { container: c2 } = render(<ToolAccordion msg={msgCandidate} />);
    const brain2 = c2.querySelector('svg.lucide-brain');
    expect(brain2).not.toBeNull();
    expect(brain2?.classList.contains('text-amber-600')).toBe(true);

    const msgMcp: ChatMessage = {
      id: 'tool_mem_mcp',
      role: 'tool',
      name: 'mcp_harni_memory_custom',
      content: '',
      timestamp: Date.now(),
      toolResult: {
        output: 'ok',
        summary: 'MCP custom memory op',
      },
    };
    const { container: c3 } = render(<ToolAccordion msg={msgMcp} />);
    const brain3 = c3.querySelector('svg.lucide-brain');
    expect(brain3).not.toBeNull();
    expect(brain3?.classList.contains('text-ag-primary')).toBe(true);
  });
});
