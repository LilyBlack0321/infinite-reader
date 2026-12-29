import { useState } from 'react'
import { t } from '../i18n'
import { PAGE_COLORS } from '../settings'
import { useReader } from '../store/useReader'
import { SurfaceOptions } from './SurfaceOptions'

export function PageColorOptions() {
  const scene = useReader(s => s.scene)
  const [color, setColor] = useState(scene?.pageColor ?? 'original')
  if (!scene) return null
  return <SurfaceOptions label={t('Page color')} value={color} items={PAGE_COLORS}
    onChange={id => { scene.setPageColor(id); setColor(id) }} />
}
