export function log(
  level: 'info' | 'warn' | 'error',
  service: string,
  message: string,
  meta: Record<string, unknown> = {}
): void {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    service,
    message,
    ...meta,
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }
}

