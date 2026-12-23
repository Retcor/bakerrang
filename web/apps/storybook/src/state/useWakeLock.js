import { useEffect } from 'react'

// Keeps the screen on while `active`, where the browser can. The browser drops
// the lock when the tab is hidden, so it is asked for again on return.
export const useWakeLock = (active) => {
  useEffect(() => {
    if (!active || !navigator.wakeLock) return undefined
    let lock = null
    let finished = false
    const release = (held) => { Promise.resolve(held?.release()).catch(() => {}) }
    const acquire = async () => {
      if (lock && !lock.released) return
      try {
        const next = await navigator.wakeLock.request('screen')
        if (finished) release(next)
        else lock = next
      } catch {}
    }
    const onVisibility = () => { if (document.visibilityState === 'visible') acquire() }
    acquire()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      finished = true
      document.removeEventListener('visibilitychange', onVisibility)
      release(lock)
    }
  }, [active])
}
