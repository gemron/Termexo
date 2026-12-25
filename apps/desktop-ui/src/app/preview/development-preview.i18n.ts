import { registerTranslations } from '../core/i18n/i18n.service';

registerTranslations({
  en: {
    'devPreview.ports': 'Development port previews',
    'devPreview.demo':
      'The demo has no development host. Connect to Termexo Desktop or Server and allow this port on the host to preview it.',
    'devPreview.hostHint':
      'Allow remote controllers to read pages and assets from an HTTP service on this host. Only allow trusted services without private data. Grants apply immediately and persist until revoked.',
    'devPreview.disabled': 'Off · no ports allowed',
    'devPreview.revoke': 'Revoke',
    'devPreview.port': 'Development port',
    'devPreview.allow': 'Allow this port',
    'devPreview.invalid':
      'Choose a new port from 1024–65535, other than the Termexo port. Up to 16 ports.',
    'devPreview.loading': 'Reading page from host…',
    'devPreview.snapshot': 'Host preview · scripts, forms and external connections are disabled.',
    'devPreview.partial': 'Some assets were skipped. Only resources on this port are included.',
    'devPreview.scripts':
      'This page needs JavaScript. Open it on the host or serve a pre-rendered version.',
    'devPreview.denied':
      'Port {port} is not authorized. Allow this port on the host in Remote access, or start Termexo Server with --preview-port {port}.',
    'devPreview.offline':
      'Could not reach the development server. Check that it serves HTTP on this host and try again.',
    'devPreview.invalidAddress':
      'Use http://localhost:PORT or http://127.0.0.1:PORT for a development preview.',
    'devPreview.unsupported': 'This content type cannot be previewed.',
    'devPreview.redirect':
      'The service returned a redirect. Enter the destination address directly.',
    'devPreview.large': 'The page is too large to preview.',
    'devPreview.busy': 'The host is processing other previews. Try again in a moment.',
    'devPreview.http': 'Development service returned HTTP {code}.',
    'devPreview.refresh': 'Reload from host',
    'devPreview.title': 'Development service on host',
  },
  'zh-CN': {
    'devPreview.ports': '开发端口预览',
    'devPreview.demo':
      '演示版未连接开发机。请连接 Termexo 桌面端或 Server，在主机上允许这个端口后再预览。',
    'devPreview.hostHint':
      '允许有控制权限的远程设备读取本机 HTTP 服务的页面和资源。只授权可信且不含敏感数据的服务。授权立即生效，撤销前持续有效。',
    'devPreview.disabled': '已关闭，尚未授权任何端口',
    'devPreview.revoke': '撤销',
    'devPreview.port': '开发服务端口',
    'devPreview.allow': '授权此端口',
    'devPreview.invalid':
      '请填入 1024 至 65535 之间未授权的端口，不能与 Termexo 监听端口相同。最多授权 16 个。',
    'devPreview.loading': '正在从主机读取页面…',
    'devPreview.snapshot': '主机页面预览 · 已停用脚本、表单提交和外部连接',
    'devPreview.partial': '部分资源未加载，仅显示同一端口内的内容。',
    'devPreview.scripts': '这个页面需要 JavaScript 才能显示。请在主机上打开，或提供预渲染页面。',
    'devPreview.denied':
      '主机尚未授权端口 {port}。请在主机「远程访问」中授权，或启动 Termexo Server 时添加 --preview-port {port}。',
    'devPreview.offline': '无法连接开发服务。请检查主机上的 HTTP 服务是否运行，然后重试。',
    'devPreview.invalidAddress':
      '开发端口预览支持 http://localhost:端口 或 http://127.0.0.1:端口。',
    'devPreview.unsupported': '暂不支持这种内容格式。',
    'devPreview.redirect': '开发服务返回了跳转，请直接输入目标地址。',
    'devPreview.large': '页面太大，无法预览。',
    'devPreview.busy': '主机正在处理其他预览，请稍后重试。',
    'devPreview.http': '开发服务返回 HTTP {code}。',
    'devPreview.refresh': '从主机重新加载',
    'devPreview.title': '主机开发服务',
  },
});
