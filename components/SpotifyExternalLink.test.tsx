// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { SpotifyExternalLink } from './SpotifyExternalLink';

const { isDesktop, openExternalURL } = vi.hoisted(() => ({ isDesktop: vi.fn(), openExternalURL: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../services/externalNavigation', () => ({ shouldUseSystemBrowser: isDesktop, openExternalURL }));

it('opens Spotify through the desktop bridge and leaves normal browser links native', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    const root = createRoot(host);
    const href = 'https://open.spotify.com/artist/13ubrt8QOOCPljQ2FL1Kca';
    try {
        await act(async () => root.render(<SpotifyExternalLink href={href}>Open in Spotify</SpotifyExternalLink>));
        const link = host.querySelector('a')!;
        expect(link.target).toBe('_blank');
        isDesktop.mockReturnValue(false);
        const browserClick = new MouseEvent('click', { bubbles: true, cancelable: true });
        link.dispatchEvent(browserClick);
        expect(browserClick.defaultPrevented).toBe(false);
        expect(openExternalURL).not.toHaveBeenCalled();
        isDesktop.mockReturnValue(true);
        const desktopClick = new MouseEvent('click', { bubbles: true, cancelable: true });
        link.dispatchEvent(desktopClick);
        expect(desktopClick.defaultPrevented).toBe(true);
        expect(openExternalURL).toHaveBeenCalledExactlyOnceWith(href);
    } finally {
        await act(async () => root.unmount());
        vi.unstubAllGlobals();
    }
});
