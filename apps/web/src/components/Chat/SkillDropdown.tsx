import React, { useState, useRef, useEffect, useCallback, memo } from 'react';
import { ChevronDown, Sparkles } from 'lucide-react';
import type { AgentSkill, AppLocale } from '@harni/types';
import { useAgentStore } from '../../store/useAgentStore.js';
import { t as translate } from '../../i18n/index.js';
import { useI18n } from '../../i18n/useI18n.js';

export interface SkillDropdownProps {
  onSelectPrompt: (prompt: string) => void;
  disabled?: boolean;
}

export function getDefaultBuiltinSkills(locale?: AppLocale): AgentSkill[] {
  return [
    {
      name: 'find-skills',
      description: translate('chat.skills.builtinDesc.findSkills', undefined, locale),
      instructions: '',
    },
    {
      name: 'frontend-design',
      description: translate('chat.skills.builtinDesc.frontendDesign', undefined, locale),
      instructions: '',
    },
    {
      name: 'git-commit-from-memory',
      description: translate('chat.skills.builtinDesc.gitCommitFromMemory', undefined, locale),
      instructions: '',
    },
    {
      name: 'grill-me',
      description: translate('chat.skills.builtinDesc.grillMe', undefined, locale),
      instructions: '',
    },
    {
      name: 'llm-as-verifier',
      description: translate('chat.skills.builtinDesc.llmAsVerifier', undefined, locale),
      instructions: '',
    },
    {
      name: 'memory-bank',
      description: translate('chat.skills.builtinDesc.memoryBank', undefined, locale),
      instructions: '',
    },
    {
      name: 'skill-creator',
      description: translate('chat.skills.builtinDesc.skillCreator', undefined, locale),
      instructions: '',
    },
  ];
}

export function isAntigravitySkill(skill: AgentSkill): boolean {
  const allowedBuiltin = ['memory-bank', 'git-commit-from-memory', 'grill-me'];
  if (allowedBuiltin.includes(skill.name.toLowerCase())) {
    return false;
  }

  const isAntigravityPath = !!(
    skill.sourcePath &&
    (skill.sourcePath.toLowerCase().includes('antigravity') ||
      skill.sourcePath.toLowerCase().includes('.gemini'))
  );
  const antigravityNames = [
    'agy-customizations',
    'antigravity_guide',
    'antigravity-guide',
    'generative_ui',
    'migrate-workflows',
    'permissioned-github',
  ];
  const nameLower = skill.name.toLowerCase();
  const isAntigravityName =
    antigravityNames.includes(nameLower) ||
    nameLower.startsWith('antigravity') ||
    nameLower.startsWith('agy-');

  return isAntigravityPath || isAntigravityName;
}

export function getAvailableSkills(skills?: AgentSkill[], locale?: AppLocale): AgentSkill[] {
  const rawSkills = skills && skills.length > 0 ? skills : getDefaultBuiltinSkills(locale);
  return rawSkills.filter((s) => !isAntigravitySkill(s));
}

export function getSkillPrompt(
  skill: { name: string; description?: string },
  locale?: AppLocale,
): string {
  const knownPrompts: Record<string, string> = {
    'find-skill': translate('chat.skills.prompts.findSkills', undefined, locale),
    'find-skills': translate('chat.skills.prompts.findSkills', undefined, locale),
    'frontend-design': translate('chat.skills.prompts.frontendDesign', undefined, locale),
    'git-commit-from-memory': translate('chat.skills.prompts.gitCommitFromMemory', undefined, locale),
    'grill-me': translate('chat.skills.prompts.grillMe', undefined, locale),
    'llm-as-verifier': translate('chat.skills.prompts.llmAsVerifier', undefined, locale),
    'memory-bank': translate('chat.skills.prompts.memoryBank', undefined, locale),
    'skill-creator': translate('chat.skills.prompts.skillCreator', undefined, locale),
    architecture_audit: translate('chat.skills.prompts.architectureAudit', undefined, locale),
    run_test_suite: translate('chat.skills.prompts.runTestSuite', undefined, locale),
    code_review: translate('chat.skills.prompts.codeReview', undefined, locale),
    git_smart_commit: translate('chat.skills.prompts.gitSmartCommit', undefined, locale),
  };

  if (knownPrompts[skill.name]) {
    return knownPrompts[skill.name];
  }

  if (skill.description && skill.description.trim()) {
    const desc = skill.description.trim();
    // Strip leading colon/prefix if present
    const cleanDesc = desc.replace(/^([：:])\s*/, '');
    if (cleanDesc.startsWith('請') || cleanDesc.startsWith('幫')) {
      return `請使用 ${skill.name} 技能${cleanDesc.startsWith('請') ? cleanDesc.slice(1) : cleanDesc}`;
    }
    if (cleanDesc.startsWith('请') || cleanDesc.startsWith('帮')) {
      return `请使用 ${skill.name} 技能${cleanDesc.startsWith('请') ? cleanDesc.slice(1) : cleanDesc}`;
    }
    return translate(
      'chat.skills.prompts.withDescription',
      { name: skill.name, description: cleanDesc },
      locale,
    );
  }

  return translate('chat.skills.prompts.fallback', { name: skill.name }, locale);
}

export function getSkillIcon(name: string, category?: string): string {
  if (name.includes('find') || name.includes('search')) return '🔍';
  if (name.includes('frontend') || name.includes('design') || name.includes('ui')) return '🎨';
  if (name.includes('commit') || name.includes('git')) return '📦';
  if (name.includes('verifier') || name.includes('verify') || name.includes('review')) return '🛡️';
  if (name.includes('memory') || name.includes('bank')) return '🧠';
  if (name.includes('grill') || name.includes('interview')) return '🔥';
  if (name.includes('creator') || name.includes('create') || name.includes('custom')) return '✨';
  if (name.includes('test')) return '🧪';
  if (name.includes('arch') || name.includes('structure')) return '🏗️';
  switch (category) {
    case 'testing': return '🧪';
    case 'git': return '📦';
    case 'refactor': return '🛡️';
    case 'architecture': return '🏗️';
    case 'workflow': return '⚡';
    default: return '✨';
  }
}

export function getSkillDisplayName(skill: AgentSkill, locale?: AppLocale): string {
  const knownTitles: Record<string, string> = {
    'find-skill': translate('chat.skills.titles.findSkills', undefined, locale),
    'find-skills': translate('chat.skills.titles.findSkills', undefined, locale),
    'frontend-design': translate('chat.skills.titles.frontendDesign', undefined, locale),
    'git-commit-from-memory': translate('chat.skills.titles.gitCommitFromMemory', undefined, locale),
    'grill-me': translate('chat.skills.titles.grillMe', undefined, locale),
    'llm-as-verifier': translate('chat.skills.titles.llmAsVerifier', undefined, locale),
    'memory-bank': translate('chat.skills.titles.memoryBank', undefined, locale),
    'skill-creator': translate('chat.skills.titles.skillCreator', undefined, locale),
    architecture_audit: translate('chat.skills.titles.architectureAudit', undefined, locale),
    run_test_suite: translate('chat.skills.titles.runTestSuite', undefined, locale),
    code_review: translate('chat.skills.titles.codeReview', undefined, locale),
    git_smart_commit: translate('chat.skills.titles.gitSmartCommit', undefined, locale),
  };
  return knownTitles[skill.name] || skill.name;
}

export const SkillDropdown: React.FC<SkillDropdownProps> = memo(({
  onSelectPrompt,
  disabled = false,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const { t, locale } = useI18n();

  const skills = useAgentStore((s) => s.skills);
  const fetchSkills = useAgentStore((s) => s.fetchSkills);

  // Available skills list: combine store skills or fallback to built-in defaults, filtering out antigravity builtin skills
  const availableSkills = getAvailableSkills(skills, locale);

  useEffect(() => {
    // If skills are not yet loaded, trigger fetch
    if (!skills || skills.length === 0) {
      fetchSkills?.();
    }
  }, [skills, fetchSkills]);

  // Click outside to close
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const handleSelect = useCallback(
    (skill: AgentSkill) => {
      const prompt = getSkillPrompt(skill, locale);
      onSelectPrompt(prompt);
      setIsOpen(false);
    },
    [onSelectPrompt, locale]
  );

  return (
    <div className="relative inline-block" ref={dropdownRef}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen((prev) => !prev)}
        className={`flex items-center space-x-1.5 px-2.5 py-0.5 rounded-lg border text-[10.5px] font-medium transition-all cursor-pointer select-none disabled:opacity-40 disabled:cursor-not-allowed ${
          isOpen
            ? 'border-ag-primary/40 bg-ag-primaryLight text-ag-primary shadow-soft font-semibold'
            : 'border-ag-border bg-ag-sidebar/60 text-ag-textMuted hover:text-ag-textPrimary hover:border-ag-primary/30'
        }`}
        title={t('chat.skills.menuTitle')}
        aria-expanded={isOpen}
        aria-haspopup="menu"
      >
        <Sparkles className="h-3 w-3 text-ag-primary" />
        <span>{t('chat.skills.menuLabel')}</span>
        <ChevronDown
          className={`h-3 w-3 text-ag-textMuted transition-transform duration-150 ${
            isOpen ? 'rotate-180 text-ag-primary' : ''
          }`}
        />
      </button>

      {/* Popover Dropdown Menu */}
      {isOpen && (
        <div
          role="menu"
          className="absolute bottom-full left-0 mb-2 w-72 sm:w-80 rounded-2xl border border-ag-border bg-ag-panel shadow-soft p-1.5 z-50 animate-in fade-in zoom-in-95 duration-150 backdrop-blur-md"
        >
          <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-ag-border/50 text-[10.5px] text-ag-textMuted font-medium">
            <div className="flex items-center space-x-1 text-ag-textPrimary font-semibold">
              <Sparkles className="h-3 w-3 text-ag-primary" />
              <span>{t('chat.skills.panelHeader')}</span>
            </div>
            <span className="font-mono text-[10px] text-ag-primary bg-ag-primaryLight px-1.5 py-0.5 rounded-md">
              {t('chat.skills.availableCount', { count: availableSkills.length })}
            </span>
          </div>

          <div className="max-h-64 overflow-y-auto p-1 custom-scrollbar space-y-1">
            {availableSkills.map((skill) => {
              const icon = getSkillIcon(skill.name, skill.category);
              const displayName = getSkillDisplayName(skill, locale);

              return (
                <button
                  key={skill.name}
                  type="button"
                  role="menuitem"
                  onClick={() => handleSelect(skill)}
                  className="flex items-start space-x-2.5 w-full p-2 rounded-xl text-left transition-all hover:bg-ag-primaryLight hover:border-ag-primary/30 border border-transparent group cursor-pointer"
                >
                  <span className="text-sm shrink-0 mt-0.5 select-none">{icon}</span>
                  <div className="flex flex-col min-w-0 flex-1">
                    <span className="font-medium text-xs text-ag-textPrimary group-hover:text-ag-primary transition-colors truncate">
                      {displayName}
                    </span>
                    <span className="text-[11px] text-ag-textMuted line-clamp-1 leading-snug mt-0.5">
                      {skill.description}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});

SkillDropdown.displayName = 'SkillDropdown';

