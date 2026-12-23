export const formatDate = (iso, long = false) => {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.valueOf())) return ''
  return date.toLocaleDateString('en-US', long ? { month: 'long', day: 'numeric', year: 'numeric' } : { day: 'numeric', month: 'short' })
}
