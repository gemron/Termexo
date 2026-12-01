import { Component, computed, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { registerTranslations } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { createAppThemePalette, DEFAULT_THEME, THEME_IDS } from '../core/models/theme-palette';
import {
  AppearancePreferencesService,
  SYSTEM_UI_FONT,
  UI_FONT_SIZES,
} from '../core/services/appearance-preferences.service';
import { isTauriRuntime } from '../core/services/tauri-runtime';
import { IconComponent } from '../shared/icon/icon';
import { TerminalFontService } from '../terminal/terminal-font.service';

registerTranslations({
  en: {
    'appearance.theme': 'Color theme',
    'appearance.tide': 'Tide',
    'appearance.amber': 'Amber',
    'appearance.iris': 'Iris',
    'appearance.pine': 'Pine',
    'appearance.default': 'Default',
    'appearance.workspaceAccent': 'Use custom workspace accent colors',
    'appearance.title': 'Appearance',
    'appearance.search': 'appearance interface font text size typography theme color palette',
    'appearance.family': 'Interface font',
    'appearance.defaultFont': 'Termexo default',
    'appearance.systemFont': 'System font',
    'appearance.installedFonts': 'Installed fonts',
    'appearance.size': 'Interface text size',
    'appearance.preview': 'Preview',
    'appearance.sample': 'Open the terminal to review the request.',
    'appearance.reset': 'Restore defaults',
    'appearance.terminalHint':
      'Use the terminal toolbar to change the font and size of terminal text.',
  },
  'zh-CN': {
    'appearance.theme': '配色主题',
    'appearance.tide': '潮汐',
    'appearance.amber': '琥珀',
    'appearance.iris': '鸢尾',
    'appearance.pine': '松林',
    'appearance.default': '默认',
    'appearance.workspaceAccent': '使用工作区自定义强调色',
    'appearance.title': '外观',
    'appearance.search': '外观 界面 显示 字体 字号 文字 大小 主题 颜色 配色 皮肤',
    'appearance.family': '界面字体',
    'appearance.defaultFont': 'Termexo 默认',
    'appearance.systemFont': '系统字体',
    'appearance.installedFonts': '已安装字体',
    'appearance.size': '界面字号',
    'appearance.preview': '预览',
    'appearance.sample': '打开终端，查看等待确认的请求。',
    'appearance.reset': '恢复默认',
    'appearance.terminalHint': '终端正文的字体和字号可以在终端工具栏单独调整。',
  },
  es: {
    'appearance.theme': 'Tema de color',
    'appearance.tide': 'Marea',
    'appearance.amber': 'Ámbar',
    'appearance.iris': 'Iris',
    'appearance.pine': 'Pino',
    'appearance.default': 'Por defecto',
    'appearance.workspaceAccent': 'Usar los colores personalizados del espacio de trabajo',
    'appearance.title': 'Apariencia',
    'appearance.search': 'apariencia interfaz fuente tipografía tamaño texto tema color paleta',
    'appearance.family': 'Fuente de la interfaz',
    'appearance.defaultFont': 'Predeterminada de Termexo',
    'appearance.systemFont': 'Fuente del sistema',
    'appearance.installedFonts': 'Fuentes instaladas',
    'appearance.size': 'Tamaño del texto',
    'appearance.preview': 'Vista previa',
    'appearance.sample': 'Abre la terminal para revisar la solicitud.',
    'appearance.reset': 'Restaurar valores predeterminados',
    'appearance.terminalHint':
      'Cambia la fuente y el tamaño del texto de la terminal desde su barra de herramientas.',
  },
  fr: {
    'appearance.theme': 'Thème de couleurs',
    'appearance.tide': 'Marée',
    'appearance.amber': 'Ambre',
    'appearance.iris': 'Iris',
    'appearance.pine': 'Pin',
    'appearance.default': 'Par défaut',
    'appearance.workspaceAccent': 'Utiliser les couleurs personnalisées de l’espace de travail',
    'appearance.title': 'Apparence',
    'appearance.search':
      'apparence interface police typographie taille texte thème couleur palette',
    'appearance.family': 'Police de l’interface',
    'appearance.defaultFont': 'Police par défaut de Termexo',
    'appearance.systemFont': 'Police du système',
    'appearance.installedFonts': 'Polices installées',
    'appearance.size': 'Taille du texte',
    'appearance.preview': 'Aperçu',
    'appearance.sample': 'Ouvrez le terminal pour examiner la demande.',
    'appearance.reset': 'Rétablir les valeurs par défaut',
    'appearance.terminalHint':
      'Modifiez la police et la taille du texte du terminal dans sa barre d’outils.',
  },
  de: {
    'appearance.theme': 'Farbschema',
    'appearance.tide': 'Gezeiten',
    'appearance.amber': 'Bernstein',
    'appearance.iris': 'Iris',
    'appearance.pine': 'Kiefer',
    'appearance.default': 'Standard',
    'appearance.workspaceAccent': 'Eigene Akzentfarben der Arbeitsbereiche verwenden',
    'appearance.title': 'Darstellung',
    'appearance.search':
      'darstellung oberfläche schrift schriftart schriftgröße text farbschema thema farbe',
    'appearance.family': 'Schriftart der Oberfläche',
    'appearance.defaultFont': 'Termexo-Standardschrift',
    'appearance.systemFont': 'Systemschrift',
    'appearance.installedFonts': 'Installierte Schriften',
    'appearance.size': 'Schriftgröße der Oberfläche',
    'appearance.preview': 'Vorschau',
    'appearance.sample': 'Öffne das Terminal, um die Anfrage zu prüfen.',
    'appearance.reset': 'Standard wiederherstellen',
    'appearance.terminalHint':
      'Schriftart und Schriftgröße des Terminaltexts lassen sich in der Terminal-Werkzeugleiste ändern.',
  },
  ja: {
    'appearance.theme': 'カラーテーマ',
    'appearance.tide': '潮汐',
    'appearance.amber': '琥珀',
    'appearance.iris': '菖蒲',
    'appearance.pine': '松林',
    'appearance.default': '既定',
    'appearance.workspaceAccent': 'ワークスペースのカスタムアクセント色を使う',
    'appearance.title': '外観',
    'appearance.search': '外観 表示 フォント 文字 サイズ テーマ 色 配色',
    'appearance.family': '画面のフォント',
    'appearance.defaultFont': 'Termexo の既定',
    'appearance.systemFont': 'システムフォント',
    'appearance.installedFonts': 'インストール済みのフォント',
    'appearance.size': '画面の文字サイズ',
    'appearance.preview': 'プレビュー',
    'appearance.sample': 'ターミナルを開いてリクエストを確認します。',
    'appearance.reset': '既定に戻す',
    'appearance.terminalHint':
      'ターミナル内のフォントと文字サイズは、ターミナルのツールバーで変更できます。',
  },
  ko: {
    'appearance.theme': '색상 테마',
    'appearance.tide': '밀물',
    'appearance.amber': '호박',
    'appearance.iris': '붓꽃',
    'appearance.pine': '솔숲',
    'appearance.default': '기본',
    'appearance.workspaceAccent': '작업 공간의 사용자 지정 강조색 사용',
    'appearance.title': '모양',
    'appearance.search': '모양 화면 글꼴 폰트 글자 크기 테마 색상 팔레트',
    'appearance.family': '화면 글꼴',
    'appearance.defaultFont': 'Termexo 기본값',
    'appearance.systemFont': '시스템 글꼴',
    'appearance.installedFonts': '설치된 글꼴',
    'appearance.size': '화면 글자 크기',
    'appearance.preview': '미리보기',
    'appearance.sample': '터미널을 열어 요청을 검토하세요.',
    'appearance.reset': '기본값 복원',
    'appearance.terminalHint':
      '터미널 도구 모음에서 터미널의 글꼴과 글자 크기를 변경할 수 있습니다.',
  },
});

@Component({
  selector: 'app-appearance-panel',
  imports: [FormsModule, IconComponent, TranslatePipe],
  template: `
    <section aria-labelledby="appearance-title">
      <header>
        <h3 id="appearance-title">{{ 'appearance.title' | t }}</h3>
        <button type="button" class="btn btn-ghost btn-sm" (click)="preferences.reset()">
          <app-icon name="refresh" [size]="14" />
          {{ 'appearance.reset' | t }}
        </button>
      </header>

      <fieldset class="theme-field">
        <legend>{{ 'appearance.theme' | t }}</legend>
        <div class="theme-grid">
          @for (option of themes; track option.id) {
            <label
              class="theme-card"
              [class.selected]="preferences.theme() === option.id"
              [style.--sample-accent]="option.palette.accent"
              [style.--sample-paper]="option.palette.surfaceInset"
              [style.--sample-chrome]="option.palette.surfaceRaised"
              [style.--sample-text]="option.palette.text"
            >
              <input
                type="radio"
                name="ui-theme"
                [value]="option.id"
                [checked]="preferences.theme() === option.id"
                (change)="preferences.setTheme(option.id)"
              />
              <span class="theme-sample" aria-hidden="true">
                <span class="sample-rail"><i></i><i></i><i></i></span>
                <span class="sample-editor"><i></i><i></i><i></i></span>
              </span>
              <span class="theme-caption">
                <strong>{{ 'appearance.' + option.id | t }}</strong>
                @if (option.id === defaultTheme) {
                  <small>{{ 'appearance.default' | t }}</small>
                }
                <span class="choice-mark" aria-hidden="true">
                  @if (preferences.theme() === option.id) {
                    <app-icon name="check" [size]="12" />
                  }
                </span>
              </span>
            </label>
          }
        </div>
        <label class="workspace-accent">
          <input
            type="checkbox"
            [checked]="preferences.useWorkspaceAccent()"
            (change)="preferences.setUseWorkspaceAccent($any($event.target).checked)"
          />
          {{ 'appearance.workspaceAccent' | t }}
        </label>
      </fieldset>

      <div class="font-fields">
        <label>
          <span>{{ 'appearance.family' | t }}</span>
          <select
            class="select"
            [ngModel]="preferences.value().family"
            (ngModelChange)="preferences.setFamily($event)"
          >
            <option [ngValue]="null">{{ 'appearance.defaultFont' | t }}</option>
            <option [ngValue]="systemFont">{{ 'appearance.systemFont' | t }}</option>
            @if (installedFonts().length) {
              <optgroup [label]="'appearance.installedFonts' | t">
                @for (name of installedFonts(); track name) {
                  <option [ngValue]="name">{{ name }}</option>
                }
              </optgroup>
            }
          </select>
        </label>
        <fieldset>
          <legend>{{ 'appearance.size' | t }}</legend>
          <div class="font-sizes">
            @for (size of sizes; track size) {
              <label [class.selected]="preferences.value().size === size">
                <input
                  type="radio"
                  name="ui-font-size"
                  [checked]="preferences.value().size === size"
                  (change)="preferences.setSize(size)"
                />
                <span>{{ size }} px</span>
              </label>
            }
          </div>
        </fieldset>
      </div>

      <figure>
        <figcaption>{{ 'appearance.preview' | t }}</figcaption>
        <div class="preview-content">
          <span class="preview-icon"><app-icon name="terminal" [size]="17" /></span>
          <div class="preview-text">
            <div class="preview-title">
              <strong>Claude Code</strong>
              <span class="preview-status">{{ 'notice.waitingApproval' | t }}</span>
            </div>
            <p>{{ 'appearance.sample' | t }}</p>
          </div>
        </div>
      </figure>
      <p class="terminal-hint">{{ 'appearance.terminalHint' | t }}</p>
    </section>
  `,
  styleUrl: './appearance-panel.scss',
})
export class AppearancePanelComponent {
  protected readonly preferences = inject(AppearancePreferencesService);
  protected readonly defaultTheme = DEFAULT_THEME;
  protected readonly themes = THEME_IDS.map((id) => ({
    id,
    palette: createAppThemePalette(undefined, id),
  }));
  private readonly fonts = inject(TerminalFontService);
  protected readonly systemFont = SYSTEM_UI_FONT;
  protected readonly sizes = UI_FONT_SIZES;
  protected readonly installedFonts = computed(() => {
    const current = this.preferences.value().family;
    const names = this.fonts
      .fonts()
      .filter((font) => !font.monospaced)
      .map((font) => font.name);
    if (current && current !== SYSTEM_UI_FONT && !names.includes(current)) {
      return [current, ...names];
    }
    return names;
  });

  constructor() {
    if (isTauriRuntime()) {
      void this.fonts.load();
    }
  }
}
