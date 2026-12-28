import { registerTranslations, type TranslationBundle } from './i18n.service';

const PROJECT_LINK_TRANSLATIONS: TranslationBundle = {
  en: {
    'projectLinks.group': 'Termexo project links',
    'projectLinks.openFailed': 'Unable to open the link',
  },
  'zh-CN': {
    'projectLinks.group': 'Termexo 项目入口',
    'projectLinks.openFailed': '无法打开链接',
  },
  es: {
    'projectLinks.group': 'Enlaces de Termexo',
    'projectLinks.openFailed': 'No se pudo abrir el enlace',
  },
  fr: {
    'projectLinks.group': 'Liens du projet Termexo',
    'projectLinks.openFailed': 'Impossible d’ouvrir le lien',
  },
  de: {
    'projectLinks.group': 'Termexo-Projektlinks',
    'projectLinks.openFailed': 'Link konnte nicht geöffnet werden',
  },
  ja: {
    'projectLinks.group': 'Termexo プロジェクトリンク',
    'projectLinks.openFailed': 'リンクを開けませんでした',
  },
  ko: {
    'projectLinks.group': 'Termexo 프로젝트 링크',
    'projectLinks.openFailed': '링크를 열 수 없습니다',
  },
};

export function registerProjectLinkTranslations(): void {
  registerTranslations(PROJECT_LINK_TRANSLATIONS);
}
