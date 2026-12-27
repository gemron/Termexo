import { save } from '@tauri-apps/plugin-dialog';
import { invoke } from '../core/services/backend-bridge';
import { runtimeMode } from '../core/services/tauri-runtime';

export async function saveLocalDocument(filename: string, contents: string, format: 'md' | 'json') {
  const mode = runtimeMode();
  if (mode === 'remote') throw new Error('project.scopeChanged');
  if (mode === 'desktop') {
    const path = await save({
      defaultPath: filename,
      filters: [{ name: format === 'md' ? 'Markdown' : 'JSON', extensions: [format] }],
    });
    if (!path) return false;
    return invoke<void>('write_handoff_document', { path, contents }).then(() => true);
  }
  const url = URL.createObjectURL(
    new Blob([contents], {
      type: format === 'md' ? 'text/markdown;charset=utf-8' : 'application/json',
    }),
  );
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  return true;
}
