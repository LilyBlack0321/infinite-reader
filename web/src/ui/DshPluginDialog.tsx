import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../i18n'
import { Icon } from './icons'
import './dsh-plugin.css'

const PLUGIN_TARBALL_PATH = '/downloads/dsh-plugin-infinite-reader.tgz'
const PLUGIN_TARBALL_URL = `https://ereader.space${PLUGIN_TARBALL_PATH}`
const PLUGIN_DESKTOP_CMD = `"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add ${PLUGIN_TARBALL_URL}`
const PLUGIN_WEB_CMD = `dsh plugin --profile web add ${PLUGIN_TARBALL_URL}`
const PLUGIN_SOURCE_URL = 'https://github.com/dracohu2025-cloud/infinite-reader/tree/main/dsh-plugin'

type InstallTarget = 'desktop' | 'web'

/** Dialog showing how to install or download the Infinite Reader plugin for DeepSeek Harness. */
export function DshPluginDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const copyTimer = useRef<number | null>(null)
  const [target, setTarget] = useState<InstallTarget>('desktop')
  const [copied, setCopied] = useState(false)

  const installCmd = target === 'desktop' ? PLUGIN_DESKTOP_CMD : PLUGIN_WEB_CMD

  useEffect(() => {
    const el = dialog.current
    if (!el) return
    el.showModal()
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    }
  }, [])

  const selectTarget = (next: InstallTarget) => {
    setTarget(next)
    setCopied(false)
    if (copyTimer.current !== null) {
      window.clearTimeout(copyTimer.current)
      copyTimer.current = null
    }
  }

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(installCmd)
      setCopied(true)
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      const code = dialog.current?.querySelector('code')
      if (code) {
        const range = document.createRange()
        range.selectNodeContents(code)
        const sel = window.getSelection()
        sel?.removeAllRanges()
        sel?.addRange(range)
      }
    }
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="dsh-dialog"
      data-ui
      aria-labelledby="dsh-plugin-title"
      aria-describedby="dsh-plugin-desc"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === dialog.current) onClose()
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="dsh-dialog-head">
        <div className="dsh-dialog-title-wrap">
          <span className="dsh-dialog-icon" aria-hidden="true"><Icon.plug size={18} /></span>
          <div>
            <h2 id="dsh-plugin-title">{t("DeepSeek Harness 插件")}</h2>
            <div className="dsh-dialog-version">{t("适配 DSH 0.3.0-rc.5 / 0.4.x · 预构建安装包")}</div>
          </div>
        </div>
        <button type="button" className="dsh-dialog-close" aria-label={t("Close")} onClick={onClose}>
          <Icon.close size={16} />
        </button>
      </div>

      <p id="dsh-plugin-desc" className="dsh-dialog-desc">
        {t("在 DeepSeek Harness 中连接你的 ereader.space 云端书库、目录段落、划线笔记与语义检索，并支持在对话旁引用原文。")}
      </p>

      <div className="dsh-dialog-tabs" role="tablist" aria-label={t("安装目标")}>
        <button
          type="button"
          role="tab"
          aria-selected={target === 'desktop'}
          className={`dsh-dialog-tab${target === 'desktop' ? ' is-active' : ''}`}
          onClick={() => selectTarget('desktop')}
        >
          {t("桌面版 (desktop)")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={target === 'web'}
          className={`dsh-dialog-tab${target === 'web' ? ' is-active' : ''}`}
          onClick={() => selectTarget('web')}
        >
          {t("网页版 (web)")}
        </button>
      </div>

      <span className="dsh-dialog-label">
        {target === 'desktop' ? t("桌面版终端安装（先退出 App）") : t("终端一键安装")}
      </span>
      <div className="dsh-dialog-cmd">
        <code>{installCmd}</code>
        <button type="button" className="dsh-dialog-copy" onClick={() => void copyCommand()}>
          {copied ? <Icon.checkCircle size={14} /> : <Icon.copy size={14} />}
          <span>{copied ? t("已复制") : t("复制")}</span>
        </button>
      </div>

      {target === 'desktop' ? (
        <ol className="dsh-dialog-steps">
          <li>{t("先完全退出 DeepSeek Harness 桌面版，再运行上方命令（也可在桌面版「插件」页直接粘贴安装包 URL 安装）。")}</li>
          <li>{t("重新打开桌面版，在左侧栏「自动化任务」下方或右侧栏标签页指南中打开 Infinite Reader。")}</li>
          <li>{t("使用邮箱验证码登录并同意服务条款，之后即可在对话中检索书架或引用原文。")}</li>
        </ol>
      ) : (
        <ol className="dsh-dialog-steps">
          <li>{t("运行上方命令安装插件（已预构建，无需额外批准构建脚本）。")}</li>
          <li>{t("启动 dsh web，在左侧栏「自动化任务」下方或右侧栏打开 Infinite Reader，使用邮箱验证码登录并同意服务条款。")}</li>
          <li>{t("之后即可在 DSH 对话中直接检索书架、阅读段落或引用划线笔记。")}</li>
        </ol>
      )}

      <p className="dsh-dialog-note">
        {t("云端存储、向量检索与 Stripe Credits 计费仍由 ereader.space 托管；语义检索会按现有规则消耗账户 Credits。")}
      </p>

      <div className="dsh-dialog-actions">
        <a
          className="dsh-dialog-btn"
          href={PLUGIN_SOURCE_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t("查看源码")}
        </a>
        <a
          className="dsh-dialog-btn dsh-dialog-btn--primary"
          href={PLUGIN_TARBALL_PATH}
          download="dsh-plugin-infinite-reader.tgz"
        >
          <Icon.download size={16} />
          <span>{t("下载安装包 (.tgz)")}</span>
        </a>
      </div>
    </dialog>,
    document.body,
  )
}
