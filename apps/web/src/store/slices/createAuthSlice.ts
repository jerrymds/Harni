import type { StateCreator } from 'zustand';
import {
  isSupportedLocale,
  type ChatSession,
  type LLMProviderType,
  type SubagentModelTier,
  type WorkspaceFolder,
} from '@harni/types';
import type { AgentStoreState, AuthSlice } from '../types.js';
import {
  apiFetch,
  getApiBase,
  isTrustedOAuthOrigin,
  loadGoogleAuthMetadata,
  persistGoogleAuthMetadata,
  safeStorageSet,
  sanitizeSubagentModelTierMaps,
} from '../utils.js';
import {
  applyDocumentLocale,
  LOCALE_STORAGE_KEY,
  setCurrentLocale,
} from '../../i18n/index.js';

export const createAuthSlice: StateCreator<AgentStoreState, [], [], AuthSlice> = (set, get) => ({
  credentials: {},
  googleAuthInfo: loadGoogleAuthMetadata(),
  anthropicAuthInfo: null,
  openaiAuthInfo: null,

  fetchGoogleAuthStatus: async () => {
    try {
      const res = await apiFetch('/api/auth/google/status');
      if (res.ok) {
        const data = await res.json();
        set({ googleAuthInfo: data });
        // Sync non-sensitive metadata to localStorage so UI shows logged-in state immediately on refresh
        persistGoogleAuthMetadata(data);
      } else {
        // Server returned not-ok — clear any stale localStorage metadata
        persistGoogleAuthMetadata(null);
      }
    } catch (err) {
      console.warn('[createAuthSlice] Failed to fetch Google auth status:', err);
    }
  },

  saveGoogleConfig: async (clientId?: string, clientSecret?: string): Promise<boolean> => {
    try {
      const res = await apiFetch('/api/auth/google/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, clientSecret }),
      });
      if (res.ok) {
        await get().fetchGoogleAuthStatus();
        return true;
      }
    } catch (err) {
      console.warn('[createAuthSlice] Failed to save Google config:', err);
    }
    return false;
  },

  loginWithGoogle: async (_email?: string, _name?: string): Promise<boolean> => {
    const previousAuthenticatedAt = get().googleAuthInfo?.authenticatedAt || 0;
    const isElectronEnv =
      typeof navigator !== 'undefined' && /electron/i.test(navigator.userAgent);

    return new Promise((resolve) => {
      const width = 480;
      const height = 620;
      const left = window.screenX + (window.outerWidth - width) / 2;
      const top = window.screenY + (window.outerHeight - height) / 2;

      let authWindow: Window | null = null;
      try {
        authWindow = window.open(
          `${getApiBase()}/auth/google/login?lang=${encodeURIComponent(get().locale)}`,
          'GoogleAuthPopup',
          `width=${width},height=${height},left=${left},top=${top},status=no,menubar=no,toolbar=no,location=no`,
        );
      } catch (e) {
        console.warn('[createAuthSlice] Popup open failed:', e);
      }

      let settled = false;
      let completing = false;
      let checkingStatus = false;
      let closingCheckInFlight = false;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let focusListener: (() => void) | null = null;
      const deadline = Date.now() + 3 * 60 * 1000;

      const cleanup = () => {
        window.removeEventListener('message', handleMessage);
        window.removeEventListener('harni:oauth-updated', handleOAuthUpdatedEvent);
        if (focusListener) {
          window.removeEventListener('focus', focusListener);
          focusListener = null;
        }
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      };

      const finish = (ok: boolean) => {
        if (settled) return;
        if (!ok && completing) return;
        settled = true;
        cleanup();
        resolve(ok);
      };

      const completeGoogleAuth = async (authData: {
        email?: string;
        name?: string;
        picture?: string;
        authenticatedAt?: number;
      }) => {
        if (settled || completing) return;
        completing = true;
        cleanup();
        const newAuthInfo = {
          authenticated: true,
          email: authData.email,
          name: authData.name,
          picture: authData.picture,
          authenticatedAt: authData.authenticatedAt ?? Date.now(),
        };
        set({ googleAuthInfo: newAuthInfo });
        persistGoogleAuthMetadata(newAuthInfo);
        await get().fetchCredentials();
        await get().fetchModels('antigravity');
        finish(true);
      };

      const checkGoogleStatusOnce = async () => {
        if (settled || checkingStatus) return;
        checkingStatus = true;
        try {
          const res = await apiFetch('/api/auth/google/status');
          if (!res.ok) return;
          const data = (await res.json()) as {
            authenticated?: boolean;
            email?: string;
            name?: string;
            picture?: string;
            authenticatedAt?: number;
          };
          if (
            data.authenticated &&
            (data.authenticatedAt || 0) > previousAuthenticatedAt
          ) {
            await completeGoogleAuth(data);
          }
        } catch {
          // Ignore transient polling failures
        } finally {
          checkingStatus = false;
        }
      };

      const handleOAuthUpdatedEvent = (event: Event) => {
        const customEvent = event as CustomEvent<{
          provider?: string;
          success?: boolean;
          email?: string;
          name?: string;
          picture?: string;
          authenticatedAt?: number;
        }>;
        const detail = customEvent.detail;
        if (detail?.provider === 'google' && detail.success) {
          void completeGoogleAuth(detail);
        }
      };

      const handleMessage = async (event: MessageEvent) => {
        if (!isTrustedOAuthOrigin(event.origin)) {
          return;
        }
        if (authWindow && event.source && event.source !== authWindow) {
          return;
        }
        if (
          event.data &&
          event.data.type === 'GOOGLE_AUTH_SUCCESS' &&
          event.data.data &&
          typeof event.data.data === 'object'
        ) {
          await completeGoogleAuth(event.data.data);
        }
      };

      window.addEventListener('message', handleMessage);
      window.addEventListener('harni:oauth-updated', handleOAuthUpdatedEvent);

      // If popup was blocked or opened in external browser (Electron)
      if (!authWindow) {
        if (isElectronEnv) {
          focusListener = () => {
            void checkGoogleStatusOnce();
          };
          window.addEventListener('focus', focusListener);
          pollTimer = setInterval(() => {
            if (Date.now() >= deadline) {
              finish(false);
              return;
            }
            void checkGoogleStatusOnce();
          }, 1000);
          return;
        }

        cleanup();
        apiFetch('/api/auth/google/status')
          .then((res) => (res.ok ? res.json() : null))
          .then(async (data) => {
            if (data && data.authenticated) {
              set({ googleAuthInfo: data });
              persistGoogleAuthMetadata(data);
              await get().fetchCredentials();
              await get().fetchModels('antigravity');
              resolve(true);
            } else {
              resolve(false);
            }
          })
          .catch(() => resolve(false));
        return;
      }

      // Poll in case popup closes
      pollTimer = setInterval(async () => {
        if (settled || closingCheckInFlight) return;
        if (authWindow && authWindow.closed) {
          closingCheckInFlight = true;
          try {
            cleanup();
            await get().fetchGoogleAuthStatus();
            await get().fetchCredentials();
            await get().fetchModels('antigravity');
            finish(get().googleAuthInfo?.authenticated || false);
          } finally {
            closingCheckInFlight = false;
          }
        }
      }, 500);
    });
  },

  logoutGoogle: async () => {
    try {
      await apiFetch('/api/auth/google', { method: 'DELETE' });
      set({ googleAuthInfo: { authenticated: false } });
      // Clear localStorage metadata so page refresh shows logged-out state
      persistGoogleAuthMetadata(null);
      await get().fetchCredentials();
    } catch (err) {
      console.warn('[createAuthSlice] Failed to logout Google auth:', err);
    }
  },

  fetchAnthropicAuthStatus: async () => {
    try {
      const res = await apiFetch('/api/auth/anthropic/status');
      if (res.ok) {
        const data = await res.json();
        set({ anthropicAuthInfo: data });
      }
    } catch (err) {
      console.warn('[createAuthSlice] Failed to fetch Claude auth status:', err);
    }
  },

  startAnthropicLogin: async (): Promise<boolean> => {
    try {
      const res = await apiFetch(`/auth/anthropic/login?format=json&lang=${encodeURIComponent(get().locale)}`);
      if (!res.ok) return false;
      const data = await res.json();
      if (!data.url) return false;
      window.open(data.url, '_blank', 'noopener,noreferrer');
      return true;
    } catch (err) {
      console.warn('[createAuthSlice] Failed to start Claude login:', err);
      return false;
    }
  },

  submitAnthropicCode: async (code: string): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await apiFetch('/api/auth/anthropic/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      set({
        anthropicAuthInfo: {
          authenticated: true,
          email: data.email,
          organization: data.organization,
          plan: data.plan,
          authenticatedAt: data.authenticatedAt,
        },
      });
      await get().fetchCredentials();
      await get().fetchModels('anthropic');
      const claudeModels = get().availableModels['anthropic'] || [];
      if (claudeModels.length > 0 && !claudeModels.some((m) => m.id === get().selectedModel)) {
        get().setModel(claudeModels[0]!.id);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  logoutAnthropic: async () => {
    try {
      await apiFetch('/api/auth/anthropic', { method: 'DELETE' });
      set({ anthropicAuthInfo: { authenticated: false } });
      await get().fetchCredentials();
    } catch (err) {
      console.warn('[createAuthSlice] Failed to logout Claude auth:', err);
    }
  },

  fetchOpenAIAuthStatus: async () => {
    try {
      const res = await apiFetch('/api/auth/openai/status');
      if (res.ok) set({ openaiAuthInfo: await res.json() });
    } catch (err) {
      console.warn('[createAuthSlice] Failed to fetch OpenAI auth status:', err);
    }
  },

  loginWithOpenAI: async (): Promise<boolean> => {
    try {
      const previousAuthenticatedAt = get().openaiAuthInfo?.authenticatedAt || 0;
      const res = await apiFetch(`/api/auth/openai/login?lang=${encodeURIComponent(get().locale)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) return false;
      const popup = window.open(data.url, 'OpenAIAuthPopup', 'width=520,height=720,status=no,menubar=no,toolbar=no');
      const deadline = Date.now() + 5 * 60 * 1000;
      return await new Promise<boolean>((resolve) => {
        let settled = false;
        let polling = false;
        let timer: ReturnType<typeof setInterval> | null = null;

        const cleanup = () => {
          if (timer) {
            clearInterval(timer);
            timer = null;
          }
          window.removeEventListener('harni:oauth-updated', handleOAuthUpdated);
          window.removeEventListener('focus', handleFocus);
        };

        let completing = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          if (!ok && completing) return;
          settled = true;
          cleanup();
          if (ok) {
            try {
              popup?.close();
            } catch {}
          }
          resolve(ok);
        };

        const completeOpenAIAuth = async () => {
          if (settled || completing) return;
          completing = true;
          cleanup();
          await get().fetchCredentials();
          await get().fetchModels('openai');
          const models = get().availableModels.openai || [];
          if (models.length && !models.some((m) => m.id === get().selectedModel)) {
            get().setModel(models[0]!.id);
          }
          finish(true);
        };

        const checkOnce = async () => {
          if (settled || polling) return;
          polling = true;
          try {
            await get().fetchOpenAIAuthStatus();
            if (settled) return;
            const currentAuth = get().openaiAuthInfo;
            if (
              currentAuth?.authenticated &&
              (currentAuth.authenticatedAt || 0) > previousAuthenticatedAt
            ) {
              await completeOpenAIAuth();
            } else if (Date.now() >= deadline || (popup && popup.closed)) {
              finish(false);
            }
          } finally {
            polling = false;
          }
        };

        const handleOAuthUpdated = (event: Event) => {
          const detail = (
            event as CustomEvent<{
              provider?: string;
              success?: boolean;
              email?: string;
              plan?: string;
              authenticatedAt?: number;
            }>
          ).detail;
          if (detail?.provider === 'openai' && detail.success) {
            set({
              openaiAuthInfo: {
                authenticated: true,
                email: detail.email,
                plan: detail.plan,
                authenticatedAt: detail.authenticatedAt ?? Date.now(),
              },
            });
            void completeOpenAIAuth();
          }
        };

        const handleFocus = () => {
          void checkOnce();
        };

        window.addEventListener('harni:oauth-updated', handleOAuthUpdated);
        window.addEventListener('focus', handleFocus);

        timer = setInterval(() => {
          void checkOnce();
        }, 700);
      });
    } catch (err) {
      console.warn('[createAuthSlice] Failed to start OpenAI login:', err);
      return false;
    }
  },

  logoutOpenAI: async () => {
    try {
      const res = await apiFetch('/api/auth/openai', { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      set({
        openaiAuthInfo: { authenticated: false },
        ...(data.credentials ? { credentials: data.credentials } : {}),
      });
      if (!data.credentials) await get().fetchCredentials();
    } catch (err) {
      console.warn('[createAuthSlice] Failed to logout OpenAI:', err);
      throw err;
    }
  },

  fetchCredentials: async () => {
    try {
      const res = await apiFetch('/api/credentials');
      if (res.ok) {
        const data = await res.json();
        if (data && data.credentials) {
          set({ credentials: data.credentials });
        }
      }
    } catch (err) {
      console.warn('[createAuthSlice] Failed to fetch credentials:', err);
    }
  },

  saveCredential: async (provider: string, apiKey: string) => {
    try {
      const res = await apiFetch('/api/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, apiKey }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.credentials) {
          set({ credentials: data.credentials, customApiKey: '' });
        }
        // Auto refresh models after saving key
        get().fetchModels(provider as LLMProviderType);
      }
    } catch (err) {
      console.warn('[createAuthSlice] Failed to save encrypted credential:', err);
    }
  },

  deleteCredential: async (provider: string) => {
    try {
      const res = await apiFetch(`/api/credentials/${encodeURIComponent(provider)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.credentials) {
          set({ credentials: data.credentials, customApiKey: '' });
        }
        get().fetchModels(provider as LLMProviderType);
      }
    } catch (err) {
      console.warn('[createAuthSlice] Failed to delete credential:', err);
    }
  },

  initFromDB: async () => {
    try {
      // Auto-migrate any legacy plaintext key from localStorage into encrypted backend vault
      const legacyLocalApiKey = localStorage.getItem('harni_web_api_key');
      if (legacyLocalApiKey && legacyLocalApiKey.trim()) {
        const provider = get().selectedProvider;
        await get().saveCredential(provider, legacyLocalApiKey.trim());
        localStorage.removeItem('harni_web_api_key');
      }

      const res = await apiFetch('/api/db/init');
      if (res.ok) {
        const data = await res.json();
        const { folders, sessions, activeSessionId, activeFolderId, settings, credentials } = data;

        let loadedUrls: Record<string, string> = { ...get().providerBaseUrls };
        let loadedContextWindows: Record<string, number> = { ...get().modelContextWindows };
        let loadedGlobalContextWindow: number | null = get().contextWindow;
        let loadedCustomProviders = get().customProviders;
        let loadedSubagentModelTierMaps: Record<
          string,
          Partial<Record<SubagentModelTier, string>>
        > = { ...(get().subagentModelTierMaps || {}) };
        let loadedStrictOrchestration: boolean = Boolean(get().strictOrchestration);
        let loadedSubagentsEnabled: boolean = get().subagentsEnabled ?? true;
        let loadedLocalOnlyMode: boolean = Boolean(get().localOnlyMode);
        let loadedLocale = get().locale;
        let hasLoadedLocale = false;

        if (settings && typeof settings === 'object') {
          for (const [k, v] of Object.entries(settings)) {
            if (k.startsWith('base_url_') && typeof v === 'string') {
              const p = k.replace('base_url_', '');
              loadedUrls[p] = v;
            } else if (k === 'custom_providers' && typeof v === 'string') {
              try {
                const parsed = JSON.parse(v);
                if (Array.isArray(parsed)) {
                  loadedCustomProviders = parsed;
                  localStorage.setItem('harni_web_custom_providers', v);
                }
              } catch {}
            } else if (k === 'context_window' && typeof v === 'string') {
              const parsed = parseInt(v, 10);
              if (Number.isFinite(parsed) && parsed > 0) {
                loadedGlobalContextWindow = parsed;
              }
            } else if (k.startsWith('context_window_') && typeof v === 'string') {
              const modelKey = k.replace('context_window_', '');
              const parsed = parseInt(v, 10);
              if (Number.isFinite(parsed) && parsed > 0) {
                loadedContextWindows[modelKey] = parsed;
              }
            } else if (k === 'subagent_model_tier_maps' && typeof v === 'string') {
              try {
                const parsed = JSON.parse(v) as unknown;
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                  const sanitized = sanitizeSubagentModelTierMaps(parsed);
                  loadedSubagentModelTierMaps = sanitized;
                  localStorage.setItem(
                    'harni_web_subagent_model_tier_maps',
                    JSON.stringify(sanitized),
                  );
                }
              } catch {}
            } else if (k === 'strict_orchestration' && typeof v === 'string') {
              loadedStrictOrchestration = v === 'true';
              localStorage.setItem(
                'harni_web_strict_orchestration',
                String(loadedStrictOrchestration),
              );
            } else if (k === 'subagents_enabled' && typeof v === 'string') {
              loadedSubagentsEnabled = v !== 'false';
              localStorage.setItem(
                'harni_web_subagents_enabled',
                String(loadedSubagentsEnabled),
              );
            } else if (k === 'local_only_mode' && typeof v === 'string') {
              loadedLocalOnlyMode = v === 'true';
              safeStorageSet('harni_web_local_only_mode', String(loadedLocalOnlyMode));
            } else if (k === 'locale' && isSupportedLocale(v)) {
              loadedLocale = v;
              hasLoadedLocale = true;
              safeStorageSet(LOCALE_STORAGE_KEY, v);
              setCurrentLocale(v);
              applyDocumentLocale(v);
            }
          }
        }

        if (credentials) {
          set({
            credentials,
            providerBaseUrls: loadedUrls,
            customProviders: loadedCustomProviders,
            contextWindow: loadedGlobalContextWindow,
            modelContextWindows: loadedContextWindows,
            subagentModelTierMaps: loadedSubagentModelTierMaps,
            strictOrchestration: loadedStrictOrchestration,
            subagentsEnabled: loadedSubagentsEnabled,
            localOnlyMode: loadedLocalOnlyMode,
            ...(hasLoadedLocale ? { locale: loadedLocale } : {}),
          });
        } else {
          set({
            providerBaseUrls: loadedUrls,
            customProviders: loadedCustomProviders,
            contextWindow: loadedGlobalContextWindow,
            modelContextWindows: loadedContextWindows,
            subagentModelTierMaps: loadedSubagentModelTierMaps,
            strictOrchestration: loadedStrictOrchestration,
            subagentsEnabled: loadedSubagentsEnabled,
            localOnlyMode: loadedLocalOnlyMode,
            ...(hasLoadedLocale ? { locale: loadedLocale } : {}),
          });
        }

        if (Array.isArray(sessions) && sessions.length > 0) {
          // SQLite has data! Use it as primary source of truth
          const targetSession =
            sessions.find((s: ChatSession) => s.id === activeSessionId) || sessions[0]!;

          const sessionProvider = targetSession.provider || get().selectedProvider;
          const sessionModel = targetSession.model || get().selectedModel;

          set({
            folders: Array.isArray(folders) && folders.length > 0 ? folders : get().folders,
            sessions,
            currentSessionId: targetSession.id,
            activeFolderId: targetSession.folderId || activeFolderId || folders[0]?.id || 'folder_default',
            messages: targetSession.messages || [],
            selectedMode: targetSession.mode || get().selectedMode,
            selectedProvider: sessionProvider,
            selectedModel: sessionModel,
            customBaseUrl: loadedUrls[sessionProvider] || '',
            tokenUsage: targetSession.tokenUsage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
            usageBreakdown: targetSession.usageBreakdown || null,
          });

          // Fetch models for the active session's provider
          get().fetchModels(sessionProvider, undefined, loadedUrls[sessionProvider] || undefined);
          return;
        } else {
          // SQLite is empty, check if we have legacy data in localStorage to auto-migrate
          const rawFolders = localStorage.getItem('harni_web_folders');
          const rawSessions = localStorage.getItem('harni_web_sessions');

          if (rawFolders || rawSessions) {
            console.log('[createAuthSlice] Auto-migrating legacy localStorage conversations to SQLite...');
            let legacyFolders: WorkspaceFolder[] = [];
            let legacySessions: ChatSession[] = [];
            try {
              if (rawFolders) legacyFolders = JSON.parse(rawFolders);
              if (rawSessions) legacySessions = JSON.parse(rawSessions);
            } catch (parseErr) {
              console.warn('[createAuthSlice] Failed to parse legacy storage:', parseErr);
            }

            if (legacySessions.length > 0 || legacyFolders.length > 0) {
              await apiFetch('/api/db/import', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  folders: legacyFolders,
                  sessions: legacySessions,
                }),
              });

              // Re-fetch after import
              const postImportRes = await apiFetch('/api/db/init');
              if (postImportRes.ok) {
                const importedData = await postImportRes.json();
                if (importedData.sessions && importedData.sessions.length > 0) {
                  const targetSession = importedData.sessions[0];
                  const targetProv = targetSession.provider || get().selectedProvider;
                  set({
                    folders: importedData.folders || get().folders,
                    sessions: importedData.sessions,
                    currentSessionId: targetSession.id,
                    activeFolderId: targetSession.folderId || 'folder_default',
                    messages: targetSession.messages || [],
                    selectedMode: targetSession.mode || get().selectedMode,
                    selectedProvider: targetProv,
                    selectedModel: targetSession.model || get().selectedModel,
                    customBaseUrl: loadedUrls[targetProv] || '',
                    tokenUsage: targetSession.tokenUsage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
                    usageBreakdown: targetSession.usageBreakdown || null,
                  });
                  return;
                }
              }
            }
          }
        }
      }
    } catch (err) {
      console.warn('[createAuthSlice] Failed to initialize from SQLite DB:', err);
    }
  },
});
