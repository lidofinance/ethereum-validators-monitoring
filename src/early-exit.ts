// Imported first: node is PID 1 in the image and ignores a signal that has no handler.
export const SIGNALS = ['SIGTERM', 'SIGINT'] as const;
export const exitNow = () => process.exit(0);

for (const signal of SIGNALS) process.on(signal, exitNow);
