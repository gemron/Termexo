# Contributing to Termexo

English · [简体中文](CONTRIBUTING.cn.md)

## Try the workbench first

Open the [browser demo](https://www.termexo.com/demo/), click a sample terminal, type `help` and press Enter. Run `git status`, switch workspaces, or try a color theme in **Settings → Appearance**. Commands use simulated output. Real shells, local files and agent CLIs run in the desktop app.

## Pick a first change

Browse [open good first issues](https://github.com/gemron/Termexo/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22). Check the assignees and recent comments. If you want to work on one, a comment describing what you plan to try helps others coordinate. Questions and pull requests are welcome in English or Chinese.

For a bug, include the Termexo version, operating system, steps to reproduce, and expected and actual results. Mention whether you used the browser demo or desktop app. Remove tokens, pairing codes and private project data from screenshots and logs. [Open an issue](https://github.com/gemron/Termexo/issues/new/choose)

## Run your first change

For the browser UI, use Git and Node.js 24.15 or a newer 24.x. Fork the repository on GitHub, then run these commands from a terminal, replacing `YOUR-USERNAME` with your GitHub login.

```sh
git clone https://github.com/YOUR-USERNAME/Termexo.git
cd Termexo
git switch -c my-first-change
npm --prefix apps/desktop-ui ci
npm run dev
```

Open <http://127.0.0.1:4200>. Edits under `apps/desktop-ui/src/app/` reload the page. Rust and agent accounts are optional for this route.

| If you change | Where to start | How to check it |
| --- | --- | --- |
| Workbench or terminal UI | [Angular app](apps/desktop-ui/src/app) | Run `npm test` and `npm run build` from the repository root. Try the interaction in the preview. |
| Website or guides | [Website maintenance](website/README.md) | Run `node --test scripts/website-guide.test.mjs scripts/website-hero.test.mjs` from the root. |
| Desktop or PTY behavior | [Desktop build instructions](README.md#build-from-source) | Run `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` and exercise the change in the desktop app. |

## Open a pull request

Commit your change on the branch, push it to your fork, and open a pull request against `gemron/Termexo:main`. Explain the user-visible difference, reference the issue if there is one, and list the checks you ran. A before-and-after screenshot helps reviewers verify a visual change. For behavior changes, include a test that would catch the original problem.
