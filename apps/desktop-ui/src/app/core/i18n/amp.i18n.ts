import { registerTranslations } from './i18n.service';

registerTranslations({
  en: {
    'common.ampNotDetected': 'Amp CLI was not detected.',
    'launch.newAmp': 'New Amp CLI session',
    'launch.detectingAmp': 'Detecting Amp CLI',
    'launch.ampNameExample': 'Example: review recent changes',
    'launch.ampThread': 'Thread',
    'launch.ampNew': 'Start a new thread',
    'launch.ampLast': 'Continue the latest thread in this directory',
    'launch.ampPicker': 'Choose a thread in Amp',
    'launch.ampModel': 'Mode or model (optional)',
    'launch.ampModelPlaceholder': 'Amp default',
    'launch.ampModelHelp': 'Enter a mode such as high or a model in provider/model format.',
    'launch.ampModelLocked': 'Amp keeps the model of the original thread.',
    'launch.ampHelp': 'Sign in through Amp when prompted. Amp controls tool permissions. Press Ctrl+O for commands.',
    'launch.ampLoginRequired':
      'Sign in to Amp in the terminal, then retry. The prompt was not sent.',
    'launch.ampStartFailed': 'Amp could not open the thread. Check the terminal, then retry.',
    'launch.ampExportFailed':
      'Amp could not export the conversation. Check access to this thread and your Amp sign-in, then retry.',
    'launch.ampWaiting': 'Amp needs a selection in the terminal. Complete it, then retry.',
  },
  'zh-CN': {
    'common.ampNotDetected': '未检测到 Amp CLI。',
    'launch.newAmp': '新建 Amp CLI 会话',
    'launch.detectingAmp': '正在检测 Amp CLI',
    'launch.ampNameExample': '例如：审查近期改动',
    'launch.ampThread': '线程',
    'launch.ampNew': '新建线程',
    'launch.ampLast': '继续当前目录的最近线程',
    'launch.ampPicker': '在 Amp 中选择线程',
    'launch.ampModel': '模式或模型（可选）',
    'launch.ampModelPlaceholder': '使用 Amp 默认设置',
    'launch.ampModelHelp': '可填 high 等模式，或按 provider/model 格式填写模型。',
    'launch.ampModelLocked': '继续线程时，Amp 会沿用原来的模型。',
    'launch.ampHelp': '登录和工具权限由 Amp 自身管理。按 Ctrl+O 可打开命令面板。',
    'launch.ampLoginRequired': '请先在终端登录 Amp，再重试。本次未发送提示词。',
    'launch.ampStartFailed': 'Amp 无法打开线程，请检查终端提示后重试。',
    'launch.ampExportFailed': '无法导出 Amp 对话，请检查登录状态和线程访问权限后重试。',
    'launch.ampWaiting': '请先在 Amp 终端完成选项确认，再重试。',
  },
});
