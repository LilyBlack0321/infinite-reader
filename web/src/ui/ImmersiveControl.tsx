import { useEffect, useState } from 'react'
import { t } from '../i18n'
import { useReader } from '../store/useReader'
import { Icon } from './icons'

export function ImmersiveControl() {
  const setImmersive = useReader(s => s.setImmersive)
  return <button type="button" className="ib immersive-toggle" title={t('Immersive reading (I)')}
    aria-label={t('Immersive reading')} aria-keyshortcuts="i" onClick={() => setImmersive(true)}>
    <Icon.eyeOff />
  </button>
}

export function ImmersiveExit({ phone }: { phone: boolean }) {
  const setImmersive = useReader(s => s.setImmersive)
  const [hint, setHint] = useState(true)
  useEffect(() => {
    const timer = window.setTimeout(() => setHint(false), 3500)
    // Browsers can consume Esc themselves when the document is also fullscreen.
    const leaveFullscreen = () => {
      if (!document.fullscreenElement) setImmersive(false)
    }
    document.addEventListener('fullscreenchange', leaveFullscreen)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('fullscreenchange', leaveFullscreen)
    }
  }, [setImmersive])
  return <>
    {hint && <div role="status" className="immersive-hint">
      {phone ? t('Tap the center of the page to exit immersive reading') : t('Press Esc or click the bottom center to exit immersive reading')}
    </div>}
    <button className="immersive-exit" data-ui type="button" aria-keyshortcuts="Escape i" onClick={() => setImmersive(false)}>
      {t('Exit immersive reading')}
    </button>
  </>
}
