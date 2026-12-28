#!/usr/bin/env node
import { runCli } from './cli.js';

async function main(): Promise<void> {
  const controller = new AbortController();
  const handleSignal = () => {
    if (!controller.signal.aborted) {
      controller.abort();
    }
  };

  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  try {
    const exitCode = await runCli(process.argv.slice(2), {
      signal: controller.signal,
    });
    process.exitCode = exitCode;
  } finally {
    process.off('SIGINT', handleSignal);
    process.off('SIGTERM', handleSignal);
  }
}

void main();
