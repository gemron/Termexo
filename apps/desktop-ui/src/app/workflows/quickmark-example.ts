import type { PortableWorkflow } from './workflow-package';

export function quickmarkExample(zh: boolean): PortableWorkflow {
  return zh
    ? {
        format: 'termexo.workflow',
        version: 1,
        title: 'QuickMark · 修复 GitHub Bug 并交付测试版',
        workflow: 'multi_node',
        goal: '修复 Markdown 导出网页在手机端长代码块横向溢出，并处理评论区追加的图片路径空格裂图与 Windows 反斜杠兼容问题，确认同一提交通过双机检查后准备 Beta 草稿。',
        steps: [
          '核对 Issue 正文与追加评论，确认修复范围：手机端代码块不撑破页面，保留原图文件名并转义路径空格。',
          '并行开发与审查：一方修复导出样式与路径转义，另一方补全边界用例并核对导出结果。',
          '在多台机器对同一干净提交执行自动化检查，失败节点修复后单独重试，全部退出码 0 后准备测试版草稿。',
        ],
        commands: [
          'node --version',
          'node export.mjs',
          'node --test export.test.mjs',
        ],
        access: 'project-write',
        network: 'none',
        stopIf:
          '仓库目录不干净、需要联网安装依赖、或任一节点检查的提交号与当前版本不一致时，立即停止并人工核对。',
        acceptance: [
          '手机宽度（375px）下长代码块仅在代码块内部滚动，页面无横向溢出。',
          '带空格和 Windows 反斜杠的图片路径在导出 HTML 中正确编码为相对 URL，不改写原始文件名。',
          '六项自动化检查在全部节点均以退出码 0 通过，且对应同一干净 Git 提交。',
        ],
      }
    : {
        format: 'termexo.workflow',
        version: 1,
        title: 'QuickMark · Fix GitHub Bug & Prepare Beta Release',
        workflow: 'multi_node',
        goal: 'Fix mobile horizontal overflow on long code blocks in exported Markdown HTML, resolve the follow-up comment about spaces and Windows backslashes in image paths, and verify the same clean commit across nodes before preparing a beta draft.',
        steps: [
          'Review the original issue and follow-up comments: keep code blocks scrollable inside mobile viewports and URL-encode image spaces while preserving original filenames.',
          'Split implementation and review across agents: update CSS/path normalization in one pane and write edge-case tests in another.',
          'Run automated checks against the same clean Git commit on each node, retry only failing nodes after fixing, and draft the beta release once all exit with code 0.',
        ],
        commands: [
          'node --version',
          'node export.mjs',
          'node --test export.test.mjs',
        ],
        access: 'project-write',
        network: 'none',
        stopIf:
          'Stop for human review if the working tree is dirty, network access is requested, or nodes report different Git commit SHAs.',
        acceptance: [
          'At 375px mobile width, long code blocks scroll horizontally inside <pre> without overflowing the page.',
          'Image paths with spaces or Windows backslashes resolve cleanly in exported HTML while keeping original filenames intact.',
          'All six automated checks exit with code 0 on every node against the same clean Git commit.',
        ],
      };
}
