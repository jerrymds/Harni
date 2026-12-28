export const CLI_EXIT_CODES = {
  SUCCESS: 0,
  ERROR: 1,
  INVALID_USAGE: 2,
  MAX_TURNS: 3,
  VERIFICATION_FAILED: 4,
  TIMEOUT: 124,
  CANCELLED: 130,
} as const;

export type CliExitCode = (typeof CLI_EXIT_CODES)[keyof typeof CLI_EXIT_CODES];

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}
