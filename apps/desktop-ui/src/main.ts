import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { runtimeMode } from './app/core/services/tauri-runtime';
import { readMailLink } from './app/remote/mail-link';

const windowRole = new URLSearchParams(window.location.search).get('window');

const mail = runtimeMode() === 'remote' ? readMailLink() : null;
if (mail) {
  import('./app/remote/mail-terminal')
    .then(({ MailTerminalComponent, MAIL_LINK }) =>
      bootstrapApplication(MailTerminalComponent, {
        providers: [{ provide: MAIL_LINK, useValue: mail }],
      }),
    )
    .catch(() => {
      document.body.innerText = 'Termexo · Unable to open this link. 请重新打开邮件链接。';
    });
} else if (windowRole === 'floating-widget') {
  document.documentElement.classList.add('floating-widget-window');
  import('./app/floating-widget/floating-widget-app')
    .then(({ FloatingWidgetApp }) => bootstrapApplication(FloatingWidgetApp, appConfig))
    .catch((err) => console.error(err));
} else {
  import('./app/app')
    .then(({ App }) => bootstrapApplication(App, appConfig))
    .catch((err) => console.error(err));
}
