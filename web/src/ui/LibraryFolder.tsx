import { t } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { directory, directoryError, directorySupported, enableDirectory, pickDirectory, switchToBrowserShelf, type Library } from '../storage/directory'
import { storage } from '../storage'
import { useReader } from '../store/useReader'
import { Icon } from './icons'

export function LibraryFolder({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const count = useReader(s => s.library.length)
  const [target, setTarget] = useState<Library | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const run = async (action: 'pick' | 'browser' | 'copy' | 'open') => {
    setError('')
    setBusy(action === 'pick' ? '请在系统窗口中选择文件夹…' : '正在切换书架…')
    try {
      if (action === 'pick') { setTarget(await pickDirectory()); return }
      if (action === 'browser') await switchToBrowserShelf()
      else if (target) await enableDirectory(target.id, action === 'copy' ? storage : null, setBusy)
      location.reload()
    } catch (e) { setError((e as Error).message) }
    finally { setBusy('') }
  }
  return createPortal(<dialog ref={dialog} className="md3-dialog" aria-label={t('数据保存目录')} data-ui
    onCancel={e => { e.preventDefault(); if (!busy) close() }} onKeyDown={e => e.stopPropagation()}>
    <div className="md3-inner md3-stack">
      <header><div><small>{t('INFINITE READER　/　LOCAL')}</small><h2>{t('数据保存目录')}</h2></div>
        <button className="close" aria-label={t('Close')} disabled={!!busy} onClick={close}><Icon.close /></button>
      </header>
      <div className="md3-card"><small>{t('当前书架 · {0} 本', count)}</small><strong>{directory?.path || t('当前浏览器')}</strong></div>
      {directoryError && <p role="alert" className="warn">{t(directoryError)}</p>}
      <p>{t('在同一台电脑上，用任意浏览器打开这个本机服务，即可共用书籍、封面、进度、书签、批注和阅读外观。')}</p>
      <small>{t('请选择私人目录。书架以未加密的 SQLite 文件存放在 InfiniteReaderData 子目录，密码单独管理。切换前请先退出其他浏览器中的阅读页。')}</small>
      {target && <div className="md3-card">
        <small>{t('新目录 · 已有 {0} 本', target.count)}</small><strong>{target.path}</strong>
        <p>{t('复制时跳过已有相同 ID 的书，保留原书架。启用后本页会刷新。')}</p>
      </div>}
      {busy && <small role="status">{t(busy)}</small>}
      {error && <p role="alert" className="warn">{t(error)}</p>}
      {target && count > 0 && !directoryError && <button disabled={!!busy} className="primary" onClick={() => run('copy')}>{t('复制当前书架并启用')}</button>}
      {target && <button disabled={!!busy} className={count ? '' : 'primary'} onClick={() => run('open')}>{t('仅打开目录中的书架')}</button>}
      <button className={target ? '' : 'primary'} disabled={!directorySupported || !!busy} onClick={() => run('pick')}>{target ? t('重新选择') : t('选择文件夹')}</button>
      {(directory || directoryError && directorySupported) && <>
        <small>{t('切回浏览器存储后，各浏览器恢复原有副本，目录中的数据会保留。')}</small>
        <button disabled={!!busy} onClick={() => run('browser')}>{t('切回浏览器存储')}</button>
      </>}
    </div>
  </dialog>, document.body)
}
