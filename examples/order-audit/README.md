# Both reports say 37. Which one would you ship?

[简体中文](./README.cn.md) · [44-second story](https://www.termexo.com/#orders) · [Termexo](https://github.com/gemron/Termexo)

All 37 orders were placed on February 28 and paid at midnight on March 1, UTC. Finance counts successful payments. Two exports both show **February 0, March 37**. One export skips an order.

**[Try the harder case in your browser](https://www.termexo.com/order-audit.html?lang=en)** · Even the ID sums match. Can you find the two missing orders? No installation needed.

## Try it in two terminals

Save [check.mjs](./check.mjs) in an empty folder or open this directory in a checkout. Use Node.js 22 or later. The script creates sample orders in memory. It uses no packages, network, account or database.

| Terminal | Run in this directory | Exit code |
| --- | --- | --- |
| A | `node check.mjs paid` | `0` |
| B | `node check.mjs duplicate` | `1` |
| Order date | `node check.mjs ordered` | `1` |
| Browser challenge | `node check.mjs balanced` | `1` |

```text
February: 0 | March: 37 | Expected in March: 37
Missing in March: 19
Repeated in March: 18
FAIL: check the dates and IDs.
```

Export B replaces order 19 with a second copy of 18. The row count survives. An ID check catches it. The third command shows what happens if you group by order date. All 37 move back to February.

The fourth command runs the browser challenge. Replacing 18 with 19 and 21 with 20 keeps the sum at 703. Check the frequency of each ID to catch both changes. To run all five regression tests from a checkout, use `node --test check.test.mjs`.

## Try the workflow in Termexo and Fleet

In the development builds, import the [English template](./workflow.en.json) or the [Chinese template](./workflow.cn.json). Review the commands, access, network requirements and stop conditions. Confirming creates a pending task or fills in a draft. Choose the agents and targets yourself. For a multi-node check, prepare two clean checkouts of the same commit. Run `node --test check.test.mjs` for the passing case. Use `node check.mjs duplicate` to see how a failure blocks approval. [Walkthrough in Chinese](../../docs/roadmap-validation.md#templates).

## Give two agents different jobs

Open this directory in [Termexo Desktop](https://github.com/gemron/Termexo/releases/latest). Try the first prompt in Claude Code and the second in Codex. You can also [hand off the session](https://www.termexo.com/#session-handoff) after the first answer.

**Investigator**

> Read check.mjs. Before running anything, ask which date decides the reporting month and wait for my answer. Then run the paid and ordered cases. Report each exit code and both monthly totals. Leave files unchanged.

**Reviewer**

> Run the duplicate case and compare it with the paid case. Which IDs differ? Would a test of just the two monthly totals catch this? Quote the relevant output. Leave files unchanged.

Away from your desk? With [email alerts and a reachable HTTPS workbench](https://www.termexo.com/guide.en.html#email) set up, open the original terminal from the alert and type “Use payment date. Count each ID once.” Keep the link private because it allows terminal input. The host must stay awake. For an always-on machine, start the task on [Termexo Server](https://www.termexo.com/guide.en.html#headless) before leaving.

With [Fleet](https://github.com/gemron/Termexo-Fleet), put the same commit on two connected **desktops** yourself. Ask both to run both cases and return the commit, Node version, commands, exit codes and differing IDs. Compare their evidence before accepting the fix.

[Discuss the exercise](https://github.com/gemron/Termexo/discussions/64) · If you want to try the workflow again, [star Termexo on GitHub](https://github.com/gemron/Termexo).
