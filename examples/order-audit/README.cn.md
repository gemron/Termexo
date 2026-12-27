# 两份报表都是 37 笔，哪一份敢交给财务？

[English](./README.md) · [44 秒看懂场景](https://www.termexo.com/#orders) · [Termexo 主页](https://github.com/gemron/Termexo)

37 笔订单，全部在 2 月 28 日下单，3 月 1 日零点付款。按 UTC 统计成功付款的订单，两份报表都是 **2 月 0 笔，3 月 37 笔**。其中一份却少了一笔。

**[在浏览器试试进阶题](https://www.termexo.com/order-audit.html?lang=zh)** · 连编号总和都一样，还能找出漏掉的两单吗？手机也能试，无需安装。

## 开两个终端，亲手试一次

把 [check.mjs](./check.mjs) 单独保存到空目录，或进入仓库里的这个目录。使用 Node.js 22 或更高版本。脚本在内存中生成虚构订单，不用装依赖、联网、注册账号或连接数据库。

| 终端 | 在本目录运行 | 退出码 |
| --- | --- | --- |
| A | `node check.mjs paid` | `0` |
| B | `node check.mjs duplicate` | `1` |
| 按下单时间 | `node check.mjs ordered` | `1` |
| 官网进阶题 | `node check.mjs balanced` | `1` |

```text
February: 0 | March: 37 | Expected in March: 37
Missing in March: 19
Repeated in March: 18
FAIL: check the dates and IDs.
```

B 把 19 号订单换成了第二份 18 号。只数行数，两份都对。按订单号核对，漏单和重单就都找出来了。运行第三条命令，换成按下单日期统计，还能复现 37 笔一起回到 2 月的情况。

第四条命令对应官网进阶题。把 18 号换成 19 号，21 号换成 20 号，编号总和还是 703。逐一比较每个编号出现的次数，才能发现这两处变化。下载完整示例后可运行 `node --test check.test.mjs` 检查五种情况。

## 在 Termexo 和 Fleet 中复用

开发版可以导入[中文模板](./workflow.cn.json)或[英文模板](./workflow.en.json)。先核对命令、执行范围、联网要求和停止条件。确认后只生成待办或填写任务草稿，仍需自己指定执行者。多机验收时请准备同一 Git 提交的两份干净副本。用 `node --test check.test.mjs` 做通过检查，`node check.mjs duplicate` 则专门演示失败如何被拦下。[查看完整步骤](../../docs/roadmap-validation.md#templates)。

## 换成两个编程助手来查

在 [Termexo 桌面端](https://github.com/gemron/Termexo/releases/latest) 打开这个目录，下面两段话可以分别交给 Claude Code 和 Codex。也可以先让一个助手排查，再用[会话交接](https://www.termexo.com/#session-handoff)把上下文交给另一个助手复核。

**排查**

> 阅读 check.mjs。先问我报表按哪一天归属，等我回答后再运行 paid 和 ordered 两个样例。分别列出退出码和两个月的笔数。不要改文件。

**复核**

> 运行 duplicate 和 paid 两个样例。哪些订单号有差异？如果只核对两个月的笔数，能发现问题吗？引用实际输出。不要改文件。

出门后，如果已配置[邮件提醒和手机可访问的 HTTPS 工作台](https://www.termexo.com/guide.html#email)，点提醒里的链接，进入原终端回复“按付款日期，每个订单号只算一次”。链接允许输入命令，请勿转发。主机要保持运行。如果打算合上笔记本，出门前就把任务开在常在线的 [Termexo Server](https://www.termexo.com/guide.html#headless) 上。

想跨平台核对，可以先在两台已连接的**桌面端**手动准备同一份代码，再用 [Fleet](https://github.com/gemron/Termexo-Fleet) 让两边分别跑完两个样例。对照提交号、Node 版本、具体命令、退出码和订单号，再决定能否交付。

[讨论这个案例](https://github.com/gemron/Termexo/discussions/64) · 觉得有用，可以[在 GitHub 给 Termexo 加星](https://github.com/gemron/Termexo)，下次从收藏里再找到它。
