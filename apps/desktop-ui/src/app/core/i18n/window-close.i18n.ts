import { registerTranslations } from './i18n.service';

registerTranslations({
  en: {
    'windowClose.settings': 'Window behavior',
    'windowClose.search': 'close quit exit minimize system tray background window',
    'windowClose.onClose': 'When closing the main window',
    'windowClose.ask': 'Ask every time',
    'windowClose.background': 'Keep running in background',
    'windowClose.exit': 'Exit Termexo',
    'windowClose.settingsHint': 'The tray menu can reopen or exit Termexo at any time.',
    'windowClose.settingsError': 'Could not load or save the window setting. Try again.',
    'windowClose.title': 'Close Termexo?',
    'windowClose.subtitle': 'Choose what happens to your running tasks.',
    'windowClose.backgroundHint':
      'Keep terminal tasks and services running. The floating widget stays visible when enabled.',
    'windowClose.exitHint': 'Stop terminal tasks and background services, then quit.',
    'windowClose.remember': 'Remember my choice',
    'windowClose.rememberHint': 'Change this anytime in Settings → Window behavior.',
    'windowClose.error': 'Could not apply your choice. Try again or cancel.',
  },
  'zh-CN': {
    'windowClose.settings': '窗口行为',
    'windowClose.search': '关闭 退出 最小化 系统托盘 后台 窗口',
    'windowClose.onClose': '关闭主窗口时',
    'windowClose.ask': '每次询问',
    'windowClose.background': '保留后台运行',
    'windowClose.exit': '退出 Termexo',
    'windowClose.settingsHint': '可以随时从托盘菜单打开或退出 Termexo。',
    'windowClose.settingsError': '无法读取或保存窗口设置，请重试。',
    'windowClose.title': '关闭 Termexo？',
    'windowClose.subtitle': '选择如何处理正在运行的任务。',
    'windowClose.backgroundHint': '终端任务和服务会继续运行，已开启的悬浮窗会继续显示。',
    'windowClose.exitHint': '停止终端任务和后台服务，然后退出。',
    'windowClose.remember': '记住我的选择',
    'windowClose.rememberHint': '可随时在「设置 → 窗口行为」中修改。',
    'windowClose.error': '无法执行所选操作，请重试或取消。',
  },
});
