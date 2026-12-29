import { useState } from 'react'
import { t } from '../i18n'
import { PAGE_COLORS } from '../settings'
import { useReader } from '../store/useReader'
import { SurfaceOptions } from './SurfaceOptions'

export function PageColorOptions() {
  const scene = useReader(s => s.scene)
  const [, refresh] = useState(0)
  if (!scene) return null
  return <SurfaceOptions label={t('Page color')} value={scene.pageColor} items={PAGE_COLORS}
    onChange={id => { scene.setPageColor(id); refresh(n => n + 1) }} />
}
