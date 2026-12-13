export interface HelloFrame { t: 'hello'; licenseKey: string; instanceId: string; version: string }
export interface WelcomeFrame { t: 'welcome'; controlPublicKey: string; sig?: string }
export interface PingFrame { t: 'ping'; ts: number }
export interface PongFrame { t: 'pong'; ts: number }
export interface EventFrame { t: 'event'; kind: 'status'; data: unknown }
export type ControlFrame = HelloFrame | WelcomeFrame | PingFrame | PongFrame | EventFrame;

/** JSON determinístico: chaves ordenadas em todo nível, sem espaço. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  const body = keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',');
  return `{${body}}`;
}
