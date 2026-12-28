import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Button } from './Button';

describe('Button active state', () => {
  it('replaces conflicting ghost colors with an obvious filled active pill', () => {
    const html = renderToStaticMarkup(
      <Button variant="ghost" active aria-pressed="true" className="rounded-full p-2">Shuffle</Button>,
    );
    expect(html).toContain('bg-accent-green');
    expect(html).toContain('text-surface-0');
    expect(html).toContain('ring-accent-green/70');
    expect(html).not.toContain('bg-transparent');
    expect(html).not.toContain('text-text-secondary');
    expect(html).toContain('aria-pressed="true"');
  });

  it('keeps the ghost treatment when inactive', () => {
    const html = renderToStaticMarkup(
      <Button variant="ghost" aria-pressed="false">Shuffle</Button>,
    );
    expect(html).toContain('bg-transparent');
    expect(html).toContain('text-text-secondary');
    expect(html).not.toContain('bg-accent-green');
  });
});
