# Privacy and network connections

This describes Termexo's desktop application and the project's website as of
27 December 2026. Third-party agents and services have their own data practices.

## Local application data

Termexo stores workspace configuration, tasks, terminal state, and related
application records locally. Installed agent CLIs also maintain their own
configuration, authentication, session, and log files. Exporting or sharing these
records can disclose project or account information; review the chosen files first.

## Project memory, checks and drafts

Project decisions, source excerpts, saved layouts and delivery drafts stay in
the desktop database for the selected workspace. Searching messages reads local
session data on demand. The search does not export Amp conversations. Sharing
decisions with an agent requires a selection, preview and confirmation each time.
Once sent, those lines enter that agent's context. Removing a local record cannot
recall content already sent or copied elsewhere.

Checks run under the host account. The queue retains identifiers, status,
revision information and a bounded tail of output. Authorized MCP clients with
terminal access can request verification logs. Read-only Server clients cannot.
Review output for sensitive information. Workflow JSON and Markdown exports
are local files. Review every field before sharing a file or running a referenced
project script.

## Network connections

- **Issue drafts** use an unauthenticated read of the GitHub public API when
  you explicitly import or refresh an issue. This discloses the issue address
  to GitHub. Pasting a local snapshot does not contact GitHub. Saving a draft
  does not publish a release or submit a comment.

- **Updates:** automatic update checks are enabled by default and contact GitHub Releases
  or npm. Automatic and Mainland China acceleration first use the npm registry configured
  in the enabled global default proxy profile, including its proxy and npm TLS settings.
  Official sources skips that registry. Downloads can also contact the built-in China
  mirror and the archive host specified by the configured registry. Requests contain no
  project files or prompts. Automatic checks can be disabled; manual checks remain available.
- **Model catalog:** the application fetches public model metadata from
  `https://models.dev/api.json` at initialization and refreshes expired cached data.
  The catalog request does not include project files, prompts, API keys, or account credentials.
- **Daily briefing:** the topbar briefing button checks the public archive index at
  `https://www.termexo.com/daily/` once at startup so it can mark a new issue, and opening
  the briefing drawer fetches the selected issue page from the same directory. The last read
  issue date and a cached copy of the latest issue stay in local storage. The requests carry
  no project files, prompts, API keys, or account credentials.
- **Agents, models, authentication, and quota:** installed agents and configured
  providers may contact their respective services. Requests can use account or API
  credentials and carry prompts or project content according to the user's actions,
  CLI behavior, and provider configuration. Consult those providers' privacy policies.
- **Preview and links:** opening a website or other external resource contacts its
  destination. That website's own policies apply.
- **Remote access:** disabled by default. When enabled, connected clients can receive
  workspace and terminal data according to the remote feature's permissions. A
  configured relay also receives connection information. Operators choose the relay
  and who receives access.
- **Third-party notifications:** enabled notification channels send their configured
  messages to the selected destination. These can contain project/task/session names,
  agent and model names, branch information, event type, and time. The global switch
  and channel settings control these notifications.
- **Email notifications** are opt-in. Your host contacts your SMTP server to send
  a test message and selected alerts. It stores the SMTP credential in the host
  credential store. Messages can include workspace, terminal or task names, an
  agent identifier and the event type. They omit prompt bodies and terminal output.
  When quick links are enabled and available, the email provider and recipient
  also receive a single-use credential. Anyone who redeems it can read and type
  in the running terminal for up to 15 minutes from issuance. The browser can
  keep a replacement credential in that tab's session storage for reconnection.
  Disconnecting the mailbox or disabling links revokes existing quick access.
- **Installations and updates of tools:** requesting CLI installation or updates can
  contact package registries and vendor download services.

Network services can receive normal request information, such as the connecting IP
address and HTTP headers. Public metadata requests are separate from uploading
workspace content; the catalog and updater do not receive project-file payloads.

## Website

The production website uses the Busuanzi third-party page-view counter. Its requests
can expose the visitor's IP address and website origin to that service. This website
counter is not included in the desktop application or remote workbench. See the
[website maintenance notes](../website/README.md) for its implementation and limitations.

## Signing and support

Code-signing services receive the release artifacts and build-origin information
needed to sign a release. Project source and release artifacts are public. Signing
credentials remain in the chosen service and GitHub's secret storage.
The SignPath application was submitted on 27 October 2026 and is awaiting review;
no approval or signing is claimed.

Information voluntarily included in a GitHub issue or support request is sent to
that destination and may become public. Use [GitHub issues](https://github.com/gemron/Termexo/issues)
for general questions without attaching credentials or private session data.
