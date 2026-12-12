// P044-T009: shared CLI error and I/O types.
//
// Kept in its own module so the subcommand implementations
// (./analyze.ts, ./reportCommand.ts, ./demo.ts) can raise CLI errors
// without importing the dispatcher (./main.ts), which imports them.

/** Where the CLI writes. Injected so tests can capture output. */
export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/**
 * A CLI failure with its exit code attached. Exit-code contract
 * (documented in README.md and ./main.ts):
 *   0 — success (including an UNKNOWN analysis verdict);
 *   1 — runtime failure (unreadable cwd/input, malformed report JSON,
 *       unwritable --out, demo fixture failure, internal error);
 *   2 — usage / argument error (see UsageError in ./args.ts).
 */
export class CliError extends Error {
  readonly exitCode: number;

  constructor(exitCode: number, message: string) {
    super(message);
    this.name = "CliError";
    this.exitCode = exitCode;
  }
}
