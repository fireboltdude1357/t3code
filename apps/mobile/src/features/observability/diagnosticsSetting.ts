// Start off until the saved connection-traces preference loads.
let sending = false;
let changedSinceLoad = false;
let crashReportsOptIn = true;
let crashReportsChangedSinceLoad = false;

export const connectionTracesEnabled = () => sending;
export function setConnectionTracesEnabled(enabled: boolean): void {
  changedSinceLoad = true;
  sending = enabled;
}

export const crashReportsUserEnabled = () => crashReportsOptIn;
export function setCrashReportsUserEnabled(enabled: boolean): void {
  crashReportsChangedSinceLoad = true;
  crashReportsOptIn = enabled;
}

// Imported lazily so the persistence graph never runs ahead of the imports `index.ts` orders first.
void import("../../persistence/imperative")
  .then(({ loadPreferences }) => loadPreferences())
  .then((preferences) => {
    if (!changedSinceLoad) sending = preferences.connectionTracesEnabled !== false;
    if (!crashReportsChangedSinceLoad)
      crashReportsOptIn = preferences.crashReportsEnabled !== false;
  })
  .catch((error: unknown) => {
    console.warn("[tracing] could not read the connection traces setting", error);
  });
