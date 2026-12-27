import { app, Menu, Tray, nativeImage, systemPreferences, type NativeImage } from 'electron'
import { join } from 'node:path'
import type { StringKey } from '../renderer/src/i18n.js'

export const TRAY_FRAMES = 12
export const TRAY_FRAME_MS = 120

const trayFile = (name: string): string => join(app.isPackaged ? join(process.resourcesPath, 'tray') : join(app.getAppPath(), 'build', 'tray'), name)

function trayImages(): NativeImage[] {
  if (process.platform === 'linux') return [nativeImage.createFromPath(trayFile('tray.png'))]
  const end = process.platform === 'darwin' ? 'Template.png' : '.ico'
  return Array.from({ length: TRAY_FRAMES }, (_, frame) => nativeImage.createFromPath(trayFile(`tray-${frame}${end}`)))
}

interface TrayActions {
  onOpen(): void
  onVoice(): void
  onQuit(): void
  onInstallUpdate(): void
}

export interface TrayHandle {
  setUpdateReady(version: string | undefined): void
  setWorking(on: boolean): void
  close(): void
}

export function createTray(actions: TrayActions, say: (key: StringKey, vars?: Record<string, string>) => string): TrayHandle {
  const images = trayImages()
  const tray = new Tray(images[0]!)
  let timer: ReturnType<typeof setInterval> | undefined
  let closed = false
  const rest = (): void => {
    if (!timer) return
    clearInterval(timer)
    timer = undefined
    tray.setImage(images[0]!)
  }
  let updateReady: string | undefined
  const build = (): void => {
    tray.setToolTip(updateReady ? say('tray.updateTip', { version: updateReady }) : say('tray.tip'))
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: say('voice.open'), accelerator: 'CommandOrControl+Shift+Space', click: actions.onVoice },
        ...(updateReady !== undefined
          ? [
              { label: say('tray.restart', { version: updateReady }), click: actions.onInstallUpdate },
              { type: 'separator' as const },
            ]
          : []),
        { label: say('tray.open'), click: actions.onOpen },
        { type: 'separator' },
        { label: say('tray.quit'), click: actions.onQuit },
      ]),
    )
  }
  build()
  tray.on('click', actions.onOpen)
  return {
    setUpdateReady: (version) => {
      updateReady = version
      build()
    },
    setWorking: (on) => {
      if (!on) { rest(); return }
      if (closed || timer || images.length === 1 || systemPreferences.getAnimationSettings().prefersReducedMotion) return
      let frame = 0
      timer = setInterval(() => {
        frame = (frame + 1) % images.length
        tray.setImage(images[frame]!)
      }, TRAY_FRAME_MS)
      timer.unref()
    },
    close: () => {
      closed = true
      rest()
    },
  }
}
