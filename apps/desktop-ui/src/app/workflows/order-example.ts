import type { PortableWorkflow } from './workflow-package';
export function orderExample(zh: boolean): PortableWorkflow {
  return zh
    ? {
        format: 'termexo.workflow',
        version: 1,
        title: '37 笔订单，哪一份报表可以交付？',
        workflow: 'multi_node',
        goal: '核对两份月度报表。按 UTC 付款时间归属，每笔成功付款的订单只能计入一次。',
        steps: [
          '先确认报表口径。在含有 check.mjs 和 check.test.mjs 的目录中核对 Node.js 版本。',
          '分别运行正确样本和重复订单样本。由另一人逐项复核订单号及出现次数。',
          '记录两个月的笔数、缺失与重复的订单号、每条命令的退出码，最后运行五项自动化检查。',
        ],
        commands: [
          'node --version',
          'node check.mjs paid',
          'node check.mjs duplicate',
          'node --test check.test.mjs',
        ],
        access: 'read-only',
        network: 'none',
        stopIf: '文件缺失、需要安装依赖、需要访问真实订单或结果与预期不同，立即停止并说明原因。',
        acceptance: [
          '正确样本为 2 月 0 笔、3 月 37 笔，退出码 0。',
          '异常样本的总数相同，缺少 19 号、重复 18 号，预期退出码 1。',
          '五项自动化检查全部通过，未改动文件。',
        ],
      }
    : {
        format: 'termexo.workflow',
        version: 1,
        title: '37 orders, which report can we trust?',
        workflow: 'multi_node',
        goal: 'Check two monthly reports. Count a successful order once, in the month of its UTC payment time.',
        steps: [
          'Confirm the reporting rule. Check Node.js in the folder containing check.mjs and check.test.mjs.',
          'Run the paid and duplicate samples. Have a second reviewer compare the frequency of each order ID.',
          'Record monthly counts, missing and repeated IDs and exit codes. Run all five automated checks.',
        ],
        commands: [
          'node --version',
          'node check.mjs paid',
          'node check.mjs duplicate',
          'node --test check.test.mjs',
        ],
        access: 'read-only',
        network: 'none',
        stopIf:
          'Stop and explain if files are missing, dependencies or real customer data are needed, or results differ.',
        acceptance: [
          'The paid sample shows 0 orders for February, 37 for March, and exit code 0.',
          'The duplicate sample has the same totals, misses ID 19, repeats ID 18 and exits with the expected code 1.',
          'Five automated checks pass. No files have changed.',
        ],
      };
}
