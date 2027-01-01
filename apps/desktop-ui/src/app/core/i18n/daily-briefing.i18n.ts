import { registerTranslations, type TranslationBundle } from './i18n.service';

/**
 * Wording for the daily briefing button and drawer.
 *
 * The button sits in the deferred topbar tools and the drawer only renders on demand, so the
 * strings ship in that lazy chunk. The briefing body itself is published in Chinese on the
 * website and is shown as published, whatever the interface language.
 */
export const DAILY_BRIEFING_TRANSLATIONS: TranslationBundle = {
  en: {
    'dailyBriefing.open': 'Daily briefing',
    'dailyBriefing.openUnread': 'Daily briefing, new issue available',
    'dailyBriefing.title': 'Daily briefing',
    'dailyBriefing.close': 'Close daily briefing',
    'dailyBriefing.loading': 'Loading the briefing…',
    'dailyBriefing.loadFailed': 'Could not load the briefing from termexo.com.',
    'dailyBriefing.retry': 'Retry',
    'dailyBriefing.cached': 'Showing the cached copy from {time}; the latest issue could not be loaded.',
    'dailyBriefing.source': 'Source: termexo.com/daily · updated {time}',
    'dailyBriefing.archive': 'Past issues',
    'dailyBriefing.latest': 'Latest',
    'dailyBriefing.publishedInChinese': 'The briefing is published in Chinese.',
  },
  'zh-CN': {
    'dailyBriefing.open': '每日简报',
    'dailyBriefing.openUnread': '每日简报，有新一期',
    'dailyBriefing.title': '每日简报',
    'dailyBriefing.close': '关闭每日简报',
    'dailyBriefing.loading': '正在加载简报…',
    'dailyBriefing.loadFailed': '无法从 termexo.com 加载简报。',
    'dailyBriefing.retry': '重试',
    'dailyBriefing.cached': '正在显示 {time} 的缓存，最新一期加载失败。',
    'dailyBriefing.source': '来源：termexo.com/daily · 更新于 {time}',
    'dailyBriefing.archive': '往期',
    'dailyBriefing.latest': '最新',
    'dailyBriefing.publishedInChinese': '简报以中文发布。',
  },
  es: {
    'dailyBriefing.open': 'Resumen diario',
    'dailyBriefing.openUnread': 'Resumen diario, nueva edición disponible',
    'dailyBriefing.title': 'Resumen diario',
    'dailyBriefing.close': 'Cerrar el resumen diario',
    'dailyBriefing.loading': 'Cargando el resumen…',
    'dailyBriefing.loadFailed': 'No se pudo cargar el resumen desde termexo.com.',
    'dailyBriefing.retry': 'Reintentar',
    'dailyBriefing.cached': 'Mostrando la copia guardada de {time}; no se pudo cargar la última edición.',
    'dailyBriefing.source': 'Fuente: termexo.com/daily · actualizado {time}',
    'dailyBriefing.archive': 'Ediciones anteriores',
    'dailyBriefing.latest': 'Última',
    'dailyBriefing.publishedInChinese': 'El resumen se publica en chino.',
  },
  fr: {
    'dailyBriefing.open': 'Briefing quotidien',
    'dailyBriefing.openUnread': 'Briefing quotidien, nouveau numéro disponible',
    'dailyBriefing.title': 'Briefing quotidien',
    'dailyBriefing.close': 'Fermer le briefing quotidien',
    'dailyBriefing.loading': 'Chargement du briefing…',
    'dailyBriefing.loadFailed': 'Impossible de charger le briefing depuis termexo.com.',
    'dailyBriefing.retry': 'Réessayer',
    'dailyBriefing.cached': 'Affichage de la copie en cache de {time} ; le dernier numéro n’a pas pu être chargé.',
    'dailyBriefing.source': 'Source : termexo.com/daily · mis à jour {time}',
    'dailyBriefing.archive': 'Numéros précédents',
    'dailyBriefing.latest': 'Dernier',
    'dailyBriefing.publishedInChinese': 'Le briefing est publié en chinois.',
  },
  de: {
    'dailyBriefing.open': 'Tägliches Briefing',
    'dailyBriefing.openUnread': 'Tägliches Briefing, neue Ausgabe verfügbar',
    'dailyBriefing.title': 'Tägliches Briefing',
    'dailyBriefing.close': 'Tägliches Briefing schließen',
    'dailyBriefing.loading': 'Briefing wird geladen…',
    'dailyBriefing.loadFailed': 'Das Briefing konnte nicht von termexo.com geladen werden.',
    'dailyBriefing.retry': 'Erneut versuchen',
    'dailyBriefing.cached': 'Zeigt die zwischengespeicherte Kopie von {time}; die neueste Ausgabe konnte nicht geladen werden.',
    'dailyBriefing.source': 'Quelle: termexo.com/daily · aktualisiert {time}',
    'dailyBriefing.archive': 'Frühere Ausgaben',
    'dailyBriefing.latest': 'Neueste',
    'dailyBriefing.publishedInChinese': 'Das Briefing wird auf Chinesisch veröffentlicht.',
  },
  ja: {
    'dailyBriefing.open': 'デイリーブリーフィング',
    'dailyBriefing.openUnread': 'デイリーブリーフィング、新号があります',
    'dailyBriefing.title': 'デイリーブリーフィング',
    'dailyBriefing.close': 'デイリーブリーフィングを閉じる',
    'dailyBriefing.loading': 'ブリーフィングを読み込んでいます…',
    'dailyBriefing.loadFailed': 'termexo.com からブリーフィングを読み込めませんでした。',
    'dailyBriefing.retry': '再試行',
    'dailyBriefing.cached': '{time} のキャッシュを表示しています。最新号を読み込めませんでした。',
    'dailyBriefing.source': '出典: termexo.com/daily · {time} 更新',
    'dailyBriefing.archive': 'バックナンバー',
    'dailyBriefing.latest': '最新',
    'dailyBriefing.publishedInChinese': 'ブリーフィングは中国語で公開されています。',
  },
  ko: {
    'dailyBriefing.open': '데일리 브리핑',
    'dailyBriefing.openUnread': '데일리 브리핑, 새 호가 있습니다',
    'dailyBriefing.title': '데일리 브리핑',
    'dailyBriefing.close': '데일리 브리핑 닫기',
    'dailyBriefing.loading': '브리핑을 불러오는 중…',
    'dailyBriefing.loadFailed': 'termexo.com에서 브리핑을 불러오지 못했습니다.',
    'dailyBriefing.retry': '다시 시도',
    'dailyBriefing.cached': '{time}에 저장된 사본을 표시 중입니다. 최신 호를 불러오지 못했습니다.',
    'dailyBriefing.source': '출처: termexo.com/daily · {time} 업데이트',
    'dailyBriefing.archive': '지난 호',
    'dailyBriefing.latest': '최신',
    'dailyBriefing.publishedInChinese': '브리핑은 중국어로 발행됩니다.',
  },
};

/** Makes the wording above available; the briefing button calls it at module scope. */
export function registerDailyBriefingTranslations(): void {
  registerTranslations(DAILY_BRIEFING_TRANSLATIONS);
}
