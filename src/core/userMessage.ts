/** Keep transport diagnostics and local identifiers out of user-facing messages. */
export function userMessage(value: unknown, fallback = '無法完成操作，請檢查輸入內容後再試一次。'): string {
  const text = value instanceof Error ? value.message : typeof value === 'string' ? value : '';
  if (!text.trim() || /(?:https?:\/\/|file:\/\/|localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|[a-z]:[\\/]|\\\\|\/(?:Users|home|tmp|var|private|mnt)\/|\b(?:port|localhost|stack|errno|ECONN\w*)\b|\bat\s+\S+\s*\([^)]*:\d+|\b\d{1,3}(?:\.\d{1,3}){3}:\d+)/i.test(text)) return fallback;
  return text.slice(0, 500);
}
