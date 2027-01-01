import { ComponentFixture, TestBed } from '@angular/core/testing';

import { IconComponent } from './icon';

describe('IconComponent', () => {
  let fixture: ComponentFixture<IconComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [IconComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(IconComponent);
    fixture.componentRef.setInput('name', 'grid');
    fixture.componentRef.setInput('size', 14);
    fixture.detectChanges();
  });

  it('uses a fixed flex box without an inline SVG baseline gap', () => {
    const host = fixture.nativeElement as HTMLElement;
    const svg = host.querySelector('svg')!;

    expect(host.style.display).toBe('inline-flex');
    expect(host.style.alignItems).toBe('center');
    expect(host.style.justifyContent).toBe('center');
    expect(host.style.lineHeight).toBe('0');
    expect(host.style.width).toBe('14px');
    expect(host.style.height).toBe('14px');
    expect(svg.style.display).toBe('block');
    expect(svg.style.width).toBe('100%');
    expect(svg.style.height).toBe('100%');
  });

  it('updates the rendered Lucide icon when its inputs change', () => {
    const svg = (fixture.nativeElement as HTMLElement).querySelector('svg')!;
    const gridMarkup = svg.innerHTML;

    fixture.componentRef.setInput('name', 'maximize');
    fixture.componentRef.setInput('size', 18);
    fixture.componentRef.setInput('strokeWidth', 2.25);
    fixture.detectChanges();

    expect(svg.innerHTML).not.toBe(gridMarkup);
    expect(svg.getAttribute('width')).toBe('18');
    expect(svg.getAttribute('height')).toBe('18');
    expect(svg.getAttribute('stroke-width')).toBe('2.25');
    expect((fixture.nativeElement as HTMLElement).style.width).toBe('18px');
  });

  it('renders official multi-tone and gradient brand marks when colored is enabled', () => {
    fixture.componentRef.setInput('name', 'brand-kimi');
    fixture.componentRef.setInput('size', 24);
    fixture.componentRef.setInput('colored', true);
    fixture.detectChanges();

    const svg = (fixture.nativeElement as HTMLElement).querySelector('svg')!;
    const kimiPaths = Array.from(svg.querySelectorAll('path'));
    expect(kimiPaths).toHaveLength(2);
    expect(kimiPaths.map((p) => p.getAttribute('fill'))).toEqual(['#FFFFFF', '#1783FF']);

    fixture.componentRef.setInput('name', 'brand-antigravity');
    fixture.detectChanges();
    const gradient = svg.querySelector('defs linearGradient')!;
    expect(gradient).not.toBeNull();
    const stops = Array.from(gradient.children).filter((node) => node.tagName.toLowerCase() === 'stop');
    expect(stops.map((node) => node.getAttribute('stop-color'))).toEqual([
      '#4285F4',
      '#EA4335',
      '#FBBC04',
      '#34A853',
    ]);
    expect(svg.querySelector('path')?.getAttribute('fill')).toBe(`url(#${gradient.id})`);

    fixture.componentRef.setInput('name', 'brand-opencode');
    fixture.detectChanges();
    expect(Array.from(svg.querySelectorAll('path')).map((p) => p.getAttribute('fill'))).toEqual([
      '#4B4646',
      '#F1ECEC',
    ]);
  });
});
