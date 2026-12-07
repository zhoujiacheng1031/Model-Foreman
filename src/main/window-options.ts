import type { BrowserWindowConstructorOptions } from 'electron'

/** Native controls stay owned by the OS; the renderer only reserves their space. */
export function desktopWindowOptions(platform: NodeJS.Platform): BrowserWindowConstructorOptions {
  const material = platform === 'darwin'
    ? { transparent:true, vibrancy:'under-window' as const, visualEffectState:'active' as const }
    : platform === 'win32' ? { transparent:true, backgroundMaterial:'acrylic' as const } : {}
  return {
    width:1480, height:940, minWidth:840, minHeight:620, show:false,
    titleBarStyle:platform === 'darwin' ? 'hiddenInset' : 'default',
    ...(platform === 'darwin' ? { trafficLightPosition:{ x:16, y:11 } } : {}),
    backgroundColor:platform === 'darwin' || platform === 'win32' ? '#00000000' : '#171b1c',
    ...material
  }
}
