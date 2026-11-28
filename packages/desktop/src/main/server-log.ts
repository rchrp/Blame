// Where the workspace and preview services write their log lines. They run
// without Electron (a headless Blame server runs them too), so they never
// import electron-log: the app points this at it on start, a server at its
// own log. Until then the lines go to the console.

export type ServerLogger = {
  info(...values: unknown[]): void;
  warn(...values: unknown[]): void;
  error(...values: unknown[]): void;
};

let current: ServerLogger = console;

export function setServerLogger(logger: ServerLogger) {
  current = logger;
}

export const serverLog: ServerLogger = {
  info: (...values) => current.info(...values),
  warn: (...values) => current.warn(...values),
  error: (...values) => current.error(...values),
};
