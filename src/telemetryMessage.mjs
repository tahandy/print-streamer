/** @param {{error?: string | null} | null | undefined} status */
export function telemetryMessage(status) {
  return status?.error || 'Print Streamer status unavailable';
}
