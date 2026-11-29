import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';

const windowRole = new URLSearchParams(window.location.search).get('window');

if (windowRole === 'floating-widget') {
  document.documentElement.classList.add('floating-widget-window');
  import('./app/floating-widget/floating-widget-app')
    .then(({ FloatingWidgetApp }) => bootstrapApplication(FloatingWidgetApp, appConfig))
    .catch((err) => console.error(err));
} else {
  import('./app/app')
    .then(({ App }) => bootstrapApplication(App, appConfig))
    .catch((err) => console.error(err));
}
