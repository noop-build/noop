/** A usage-limit reset time (Unix seconds): the time today, else the date and time. */
export function formatReset(resetsAt: number) {
  const date = new Date(resetsAt * 1000)
  const sameDay = date.toDateString() === new Date().toDateString()
  return sameDay
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}
