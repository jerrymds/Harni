import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createDefaultOsSandboxConfig } from '@harni/types';
import { setCurrentLocale } from '../../../i18n/index.js';
import { useAgentStore } from '../../../store/useAgentStore.js';
import { OsSandboxSection } from './OsSandboxSection.js';

describe('OsSandboxSection', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setCurrentLocale('en');
    useAgentStore.setState({ locale: 'en' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders amber unsupported banner and disables toggle on Windows', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          config: createDefaultOsSandboxConfig(),
          capabilities: {
            platform: 'win32',
            supported: false,
            backend: 'none',
            networkAllowlistSupported: false,
            unavailableReason: 'OS-level sandboxing is not yet supported on Windows.',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    render(<OsSandboxSection />);

    const banner = await screen.findByTestId('os-sandbox-unsupported-banner');
    expect(banner).toBeInTheDocument();
    expect(screen.getByTestId('os-sandbox-status-badge')).toHaveTextContent('Unsupported on win32');

    const toggle = screen.getByRole('switch', { name: /Toggle OS-Level Shell Sandbox/i });
    expect(toggle).toBeDisabled();
  });

  it('allows enabling sandbox, configuring allowlist domains & writable paths, and saving on Linux', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/sandbox/status')) {
        return new Response(
          JSON.stringify({
            config: createDefaultOsSandboxConfig(),
            capabilities: {
              platform: 'linux',
              supported: true,
              backend: 'bubblewrap',
              binaryPath: '/usr/bin/bwrap',
              networkAllowlistSupported: true,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/sandbox/config') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            success: true,
            config: body,
            capabilities: {
              platform: 'linux',
              supported: true,
              backend: 'bubblewrap',
              binaryPath: '/usr/bin/bwrap',
              networkAllowlistSupported: true,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    render(<OsSandboxSection />);

    const toggle = await screen.findByRole('switch', { name: /Toggle OS-Level Shell Sandbox/i });
    await waitFor(() => {
      expect(toggle).not.toBeDisabled();
    });
    expect(screen.getByTestId('os-sandbox-status-badge')).toHaveTextContent('Ready (Linux bubblewrap)');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('os-sandbox-status-badge')).toHaveTextContent('Active (Linux bubblewrap)');

    const networkSelect = screen.getByLabelText('Network Policy');
    fireEvent.change(networkSelect, { target: { value: 'allowlist' } });

    const domainsInput = screen.getByLabelText(/Allowed Domains/i);
    fireEvent.change(domainsInput, { target: { value: 'registry.npmjs.org\n*.github.com' } });

    const writableInput = screen.getByLabelText(/Additional Writable Paths/i);
    fireEvent.change(writableInput, { target: { value: '/tmp/shared-cache' } });

    fireEvent.click(screen.getByRole('button', { name: /Save Sandbox Settings/i }));

    await waitFor(() => {
      expect(screen.getByText('Saved')).toBeInTheDocument();
    });

    const saveCall = fetchSpy.mock.calls.find(([url]) => String(url).includes('/api/sandbox/config'));
    expect(saveCall).toBeDefined();
    const sentPayload = JSON.parse(String(saveCall?.[1]?.body));
    expect(sentPayload.enabled).toBe(true);
    expect(sentPayload.networkMode).toBe('allowlist');
    expect(sentPayload.allowedDomains).toEqual(['registry.npmjs.org', '*.github.com']);
    expect(sentPayload.additionalWritablePaths).toEqual(['/tmp/shared-cache']);
  });
});
