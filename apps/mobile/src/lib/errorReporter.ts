type ErrorReporter = (error: unknown, properties: Readonly<Record<string, string>>) => void;

let reporter: ErrorReporter | null = null;

/** Lets a feature receive errors the app catches itself, without lower layers importing it. */
export function setErrorReporter(next: ErrorReporter | null): void {
  reporter = next;
}

export function reportError(error: unknown, properties: Readonly<Record<string, string>>): void {
  reporter?.(error, properties);
}
