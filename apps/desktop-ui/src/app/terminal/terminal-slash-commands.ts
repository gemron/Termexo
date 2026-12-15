import type { AgentType } from '../core/models/workspace.models';

export interface TerminalSlashCommand {
  readonly command: string;
  readonly descriptionZh: string;
  readonly descriptionEn: string;
  /** Whether the user typically types additional arguments after the command. */
  readonly acceptsArgs?: boolean;
}

/** Built-in slash commands supported by each coding agent CLI. */
export const AGENT_SLASH_COMMANDS: Readonly<Record<AgentType, readonly TerminalSlashCommand[]>> = {
  claude: [
    { command: '/compact', descriptionZh: '压缩当前对话上下文', descriptionEn: 'Compact conversation context', acceptsArgs: true },
    { command: '/clear', descriptionZh: '清空对话历史', descriptionEn: 'Clear conversation history' },
    { command: '/model', descriptionZh: '切换当前会话模型', descriptionEn: 'Switch active model', acceptsArgs: true },
    { command: '/resume', descriptionZh: '恢复历史会话', descriptionEn: 'Resume a previous session' },
    { command: '/plan', descriptionZh: '进入规划模式', descriptionEn: 'Enter plan mode', acceptsArgs: true },
    { command: '/context', descriptionZh: '查看上下文占用明细', descriptionEn: 'Inspect context window usage' },
    { command: '/cost', descriptionZh: '查看费用与 Token 用量', descriptionEn: 'Show token & cost summary' },
    { command: '/status', descriptionZh: '查看会话与账号状态', descriptionEn: 'Show session and auth status' },
    { command: '/review', descriptionZh: '审查当前代码改动', descriptionEn: 'Review current code changes', acceptsArgs: true },
    { command: '/memory', descriptionZh: '查看或编辑项目记忆', descriptionEn: 'View or edit CLAUDE.md memory' },
    { command: '/mcp', descriptionZh: '管理 MCP 服务连接', descriptionEn: 'Manage MCP server connections' },
    { command: '/init', descriptionZh: '初始化项目 CLAUDE.md', descriptionEn: 'Initialize project CLAUDE.md' },
    { command: '/help', descriptionZh: '显示所有可用命令', descriptionEn: 'Show available commands' },
    { command: '/exit', descriptionZh: '退出当前会话', descriptionEn: 'Exit session' },
  ],
  codex: [
    { command: '/model', descriptionZh: '切换模型与推理档位', descriptionEn: 'Switch model & reasoning effort', acceptsArgs: true },
    { command: '/compact', descriptionZh: '压缩当前对话上下文', descriptionEn: 'Compact conversation context' },
    { command: '/new', descriptionZh: '开启新会话', descriptionEn: 'Start a new conversation' },
    { command: '/resume', descriptionZh: '恢复历史会话', descriptionEn: 'Resume a previous session' },
    { command: '/review', descriptionZh: '审查代码变更', descriptionEn: 'Review code changes', acceptsArgs: true },
    { command: '/diff', descriptionZh: '查看 Git 改动差异', descriptionEn: 'Show Git diff' },
    { command: '/status', descriptionZh: '查看会话配置与 Token 用量', descriptionEn: 'Show session status & token usage' },
    { command: '/plan', descriptionZh: '切换规划模式', descriptionEn: 'Toggle plan mode', acceptsArgs: true },
    { command: '/approvals', descriptionZh: '调整审批权限模式', descriptionEn: 'Change approval policy' },
    { command: '/init', descriptionZh: '生成 AGENTS.md 指南', descriptionEn: 'Generate AGENTS.md' },
    { command: '/mcp', descriptionZh: '查看已加载的 MCP 工具', descriptionEn: 'List configured MCP tools' },
    { command: '/quit', descriptionZh: '退出 Codex CLI', descriptionEn: 'Quit Codex CLI' },
  ],
  opencode: [
    { command: '/models', descriptionZh: '切换可用模型', descriptionEn: 'Switch active model' },
    { command: '/compact', descriptionZh: '压缩会话上下文', descriptionEn: 'Summarize & compact session' },
    { command: '/new', descriptionZh: '创建新会话', descriptionEn: 'Start a new session' },
    { command: '/sessions', descriptionZh: '浏览并切换历史会话', descriptionEn: 'List and switch sessions' },
    { command: '/undo', descriptionZh: '撤销上一轮文件修改', descriptionEn: 'Undo last turn changes' },
    { command: '/redo', descriptionZh: '重做已撤销的修改', descriptionEn: 'Redo reverted changes' },
    { command: '/init', descriptionZh: '分析仓库并生成 AGENTS.md', descriptionEn: 'Initialize AGENTS.md' },
    { command: '/share', descriptionZh: '分享当前会话链接', descriptionEn: 'Share session link' },
    { command: '/help', descriptionZh: '查看内置命令帮助', descriptionEn: 'Show help' },
    { command: '/exit', descriptionZh: '退出 OpenCode', descriptionEn: 'Exit OpenCode' },
  ],
  grok: [
    { command: '/model', descriptionZh: '切换 Grok 模型', descriptionEn: 'Switch Grok model', acceptsArgs: true },
    { command: '/compact', descriptionZh: '压缩当前上下文', descriptionEn: 'Compact conversation context' },
    { command: '/clear', descriptionZh: '清空当前对话', descriptionEn: 'Clear conversation' },
    { command: '/resume', descriptionZh: '恢复历史会话', descriptionEn: 'Resume a session' },
    { command: '/status', descriptionZh: '查看会话状态与上下文占用', descriptionEn: 'Show session & context status' },
    { command: '/diff', descriptionZh: '查看当前改动', descriptionEn: 'Show current diff' },
    { command: '/help', descriptionZh: '显示命令帮助', descriptionEn: 'Show command help' },
    { command: '/exit', descriptionZh: '退出 Grok Build', descriptionEn: 'Exit Grok Build' },
  ],
  antigravity: [
    { command: '/compact', descriptionZh: '压缩当前对话上下文', descriptionEn: 'Compact conversation context' },
    { command: '/plan', descriptionZh: '先规划再执行复杂任务', descriptionEn: 'Plan before executing', acceptsArgs: true },
    { command: '/grill-me', descriptionZh: '交互式追问对齐方案', descriptionEn: 'Interactive design alignment', acceptsArgs: true },
    { command: '/goal', descriptionZh: '长程目标模式持续推进', descriptionEn: 'Long-running goal mode', acceptsArgs: true },
    { command: '/schedule', descriptionZh: '设置定时或周期任务', descriptionEn: 'Schedule timer or recurring task', acceptsArgs: true },
    { command: '/browser', descriptionZh: '启动浏览器交互任务', descriptionEn: 'Browser interaction mode', acceptsArgs: true },
    { command: '/teamwork', descriptionZh: '多 Agent 协作模式', descriptionEn: 'Multi-agent teamwork mode', acceptsArgs: true },
    { command: '/learn', descriptionZh: '持久化项目经验与规则', descriptionEn: 'Persist workflow knowledge', acceptsArgs: true },
    { command: '/boost', descriptionZh: '深度思考与严格验证模式', descriptionEn: 'Deep thinking & rigorous verification', acceptsArgs: true },
  ],
  pi: [
    { command: '/model', descriptionZh: '切换当前模型', descriptionEn: 'Switch model', acceptsArgs: true },
    { command: '/compact', descriptionZh: '压缩上下文历史', descriptionEn: 'Compact context' },
    { command: '/new', descriptionZh: '开启新会话', descriptionEn: 'Start a new session' },
    { command: '/resume', descriptionZh: '恢复历史会话', descriptionEn: 'Resume a session' },
    { command: '/clear', descriptionZh: '清空对话', descriptionEn: 'Clear conversation' },
    { command: '/help', descriptionZh: '显示命令帮助', descriptionEn: 'Show command help' },
    { command: '/exit', descriptionZh: '退出 Pi Agent', descriptionEn: 'Exit Pi Agent' },
  ],
  // Amp exposes its commands through the Ctrl+O palette.
  amp: [],
  kimi: [
    { command: '/login', descriptionZh: '登录 Kimi Code 账号或配置 API Key', descriptionEn: 'Sign in to Kimi Code or set API key' },
    { command: '/model', descriptionZh: '切换 Kimi 模型', descriptionEn: 'Switch Kimi model', acceptsArgs: true },
    { command: '/new', descriptionZh: '开启新会话', descriptionEn: 'Start a new session' },
    { command: '/sessions', descriptionZh: '浏览并恢复历史会话', descriptionEn: 'Browse and resume past sessions' },
    { command: '/fork', descriptionZh: '从当前会话分叉', descriptionEn: 'Fork current session' },
    { command: '/mcp-config', descriptionZh: '管理 MCP 服务器配置', descriptionEn: 'Configure MCP servers' },
    { command: '/help', descriptionZh: '显示命令帮助', descriptionEn: 'Show command help' },
    { command: '/exit', descriptionZh: '退出 Kimi Code', descriptionEn: 'Exit Kimi Code' },
  ],
  shell: [],
};

/**
 * Returns matching slash commands while the user is typing a single-line `/...` prefix.
 * Stops suggesting once the user inserts whitespace (moving on to arguments) or a newline.
 */
export function filterSlashCommands(
  agentType: AgentType,
  draft: string,
): readonly TerminalSlashCommand[] {
  if (!draft.startsWith('/') || /[\s\r\n]/.test(draft)) {
    return [];
  }
  const catalog = AGENT_SLASH_COMMANDS[agentType] ?? [];
  if (catalog.length === 0) {
    return [];
  }
  const query = draft.toLowerCase();
  if (query === '/') {
    return catalog;
  }
  const prefixMatches: TerminalSlashCommand[] = [];
  const otherMatches: TerminalSlashCommand[] = [];
  const needle = query.slice(1);
  const nonAscii = /[^\x20-\x7e]/.test(needle);
  for (const item of catalog) {
    const cmd = item.command.toLowerCase();
    if (cmd.startsWith(query)) {
      prefixMatches.push(item);
    } else if (
      cmd.includes(needle) ||
      (nonAscii && item.descriptionZh.toLowerCase().includes(needle))
    ) {
      otherMatches.push(item);
    }
  }
  return [...prefixMatches, ...otherMatches];
}

/**
 * True when a mobile draft is a single-line slash command (e.g. `/compact` or `/model sonnet`).
 * Such commands bypass bracketed paste so CLI TUIs invoke their slash-command parser directly.
 */
export function isSingleLineSlashCommand(text: string): boolean {
  const trimmed = text.trim();
  return /^\/\S/.test(trimmed) && !/[\r\n]/.test(trimmed);
}
