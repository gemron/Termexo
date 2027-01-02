import { describe, expect, it } from 'vitest';

import {
  briefingIssueUrl,
  briefingLanguageFor,
  parseBriefingArchive,
  parseBriefingIssue,
} from './daily-briefing';

const ARCHIVE_HTML = `<!DOCTYPE html><html><body><main>
<ul class="archive">
<li><time datetime="2027-01-02">2027-01-02</time><a href="2027-01-02.html">第二期头条</a><span class="headline">摘要</span><a href="2027-01-02.en.html" data-headline="Second issue headline">English</a></li>
</ul>
<ul class="archive">
<li><time datetime="2027-01-02">2027-01-02</time><a href="2027-01-02.html">重复的最新一期</a></li>
<li><time datetime="2027-01-01">2027-01-01</time><a href="2027-01-01.html">首期：Codex 新年全量重置</a></li>
<li><time datetime="bad">bad</time><a href="evil.html">坏行</a></li>
</ul></main></body></html>`;

const ISSUE_HTML = `<!DOCTYPE html><html><body><main><div class="shell">
<p class="lead">今日头条一句话。</p>
<section class="brief-section"><h2>一、负责人动向</h2><ul>
<li><strong>Tibo</strong>：宣布重置。<br />
<span class="why">为什么重要：额度恢复。</span><br />
<span class="src">来源：<a href="https://x.com/thsottiaux/status/1">X 原帖</a> · <a href="javascript:evil()">坏链接</a></span></li>
</ul></section>
<section class="brief-section predict"><h2>五、推断与预判</h2><ul>
<li><strong>推断：下一次重置在 1 月 3 日前后</strong>。把握程度：中。</li>
</ul></section>
</div></main></body></html>`;

describe('Daily briefing parsing', () => {
  it('reads the archive newest first, deduplicated, skipping malformed rows', () => {
    expect(parseBriefingArchive(ARCHIVE_HTML)).toEqual([
      { date: '2027-01-02', headline: '第二期头条', headlineEn: 'Second issue headline' },
      { date: '2027-01-01', headline: '首期：Codex 新年全量重置', headlineEn: '' },
    ]);
  });

  it('parses an issue into lead, sections and segments with only http(s) links', () => {
    const issue = parseBriefingIssue(ISSUE_HTML, '2027-01-01');
    expect(issue?.lead).toBe('今日头条一句话。');
    expect(issue?.sections.map((section) => [section.title, section.prediction])).toEqual([
      ['一、负责人动向', false],
      ['五、推断与预判', true],
    ]);
    const segments = issue!.sections[0].items[0];
    expect(segments[0]).toMatchObject({ text: 'Tibo', strong: true, href: null });
    const links = segments.filter((segment) => segment.href);
    expect(links).toEqual([
      expect.objectContaining({ text: 'X 原帖', href: 'https://x.com/thsottiaux/status/1' }),
    ]);
    expect(segments.some((segment) => segment.text.includes('坏链接') && !segment.href)).toBe(true);
    expect(segments.some((segment) => segment.muted && segment.breakBefore)).toBe(true);
  });

  it('picks the Chinese edition only for Chinese interfaces', () => {
    expect(briefingLanguageFor('zh-CN')).toBe('zh');
    expect(briefingLanguageFor('en')).toBe('en');
    expect(briefingLanguageFor('ja')).toBe('en');
    expect(briefingIssueUrl('2027-01-02', 'zh')).toBe(
      'https://www.termexo.com/daily/2027-01-02.html',
    );
    expect(briefingIssueUrl('2027-01-02', 'en')).toBe(
      'https://www.termexo.com/daily/2027-01-02.en.html',
    );
  });

  it('rejects a page that is not a briefing issue', () => {
    expect(parseBriefingIssue('<html><body><h1>404</h1></body></html>', '2027-01-01')).toBeNull();
    expect(
      parseBriefingIssue('<section class="brief-section"><h2>空标题</h2></section>', '2027-01-01'),
    ).toBeNull();
    expect(parseBriefingArchive('<html><body></body></html>')).toEqual([]);
  });
});
