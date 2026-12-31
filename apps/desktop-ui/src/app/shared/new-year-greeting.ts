import { Component, computed, inject, OnDestroy, signal } from '@angular/core';
import { type AppLanguage, I18nService } from '../core/i18n/i18n.service';

const greetings: Record<AppLanguage, { title: string; wish: string }> = {
  'zh-CN': { title: '新年快乐', wish: '愿新岁常欢喜，所想皆成真' },
  en: { title: 'Happy New Year!', wish: 'May your brightest ideas come to life.' },
  es: { title: '¡Feliz Año Nuevo!', wish: 'Que tus sueños se hagan realidad.' },
  fr: { title: 'Bonne année !', wish: 'Que tes rêves prennent vie.' },
  de: { title: 'Frohes neues Jahr!', wish: 'Mögen deine Wünsche wahr werden.' },
  ja: { title: 'あけましておめでとう', wish: '笑顔あふれる一年になりますように' },
  ko: { title: '새해 복 많이 받으세요', wish: '소망하는 모든 일이 이루어지길' },
};

// Draw just two compound paths per burst. Each spark travels out and
// curves down a little, with short inner rays between the longer trails.
function rays(count: number, inner: boolean): string {
  return Array.from({ length: count }, (_, i) => {
    const angle = 2 * Math.PI * (i + (inner ? 0.5 : 0)) / count;
    const radius = (inner ? 32 : 52) - (i * 7) % 11;
    const x = Math.round(Math.cos(angle) * radius);
    const y = Math.round(Math.sin(angle) * radius);
    return `M0 0 Q${x * 0.65} ${y * 0.65} ${x} ${y + (inner ? 4 : 10)}`;
  }).join(' ');
}

@Component({
  selector: 'app-new-year-greeting',
  templateUrl: './new-year-greeting.html',
  styleUrl: './new-year-greeting.scss',
  host: { '(window:blur)': 'cancel()' },
})
export class NewYearGreetingComponent implements OnDestroy {
  private readonly i18n = inject(I18nService);
  readonly copy = computed(() => greetings[this.i18n.activeLanguage()]);
  readonly visible = signal(false);
  protected readonly letters = computed(() => Array.from(this.copy().title));
  protected readonly year = signal(new Date().getFullYear());
  protected readonly trails = computed(() => ({ long: rays(26, false), short: rays(19, true) }));
  protected readonly bursts = [
    { position: 'translate(326 51)', delay: 0.15, color: '#ffcd72' },
    { position: 'translate(44 86) scale(.85)', delay: 0.57, color: '#6bf6ce' },
    { position: 'translate(345 122) scale(.64)', delay: 1.21, color: '#ff956b' },
    { position: 'translate(75 34) scale(.6)', delay: 1.93, color: '#ffe7a3' },
    { position: 'translate(313 68) scale(.85)', delay: 2.48, color: '#80ffe0' },
  ];
  private timer?: number;

  hover(event: PointerEvent): void {
    if (event.pointerType === 'touch' || event.buttons || this.visible()) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.play(), 260);
  }

  leave(event: PointerEvent): void {
    // Touch emits pointerleave after a tap. Let the greeting finish.
    if (event.pointerType !== 'touch') this.cancel();
  }

  play(): void {
    if (this.visible()) return;
    window.clearTimeout(this.timer);
    const today = new Date();
    this.year.set(today.getFullYear() + (today.getMonth() === 11 ? 1 : 0));
    this.visible.set(true);
    this.timer = window.setTimeout(() => this.cancel(), 4400);
  }

  cancel(): void {
    window.clearTimeout(this.timer);
    this.visible.set(false);
  }

  ngOnDestroy(): void {
    this.cancel();
  }
}
