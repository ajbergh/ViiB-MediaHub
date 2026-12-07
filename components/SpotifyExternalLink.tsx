import React from 'react';
import { openExternalURL, shouldUseSystemBrowser } from '../services/externalNavigation';

export function SpotifyExternalLink({ href, ...props }: Pick<React.ComponentProps<'a'>, 'children' | 'className' | 'aria-label'> & { href: string }) {
    return <a href={href} target="_blank" rel="noreferrer" {...props} onClick={event => {
        if (event.defaultPrevented || !shouldUseSystemBrowser()) return;
        event.preventDefault();
        void openExternalURL(href).catch(() => window.open(href, '_blank', 'noopener,noreferrer'));
    }} />;
}
