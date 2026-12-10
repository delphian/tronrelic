/// <reference types="vitest" />

/**
 * Tests for the structured data builders handed to plugin fetchers. Each
 * builder must resolve addresses and the publisher against the site URL it
 * was bound to, because a plugin passes only paths and never the site URL,
 * and a block that named another origin would contradict the page's
 * canonical link.
 */

import { describe, it, expect } from 'vitest';
import { createStructuredDataBuilders } from '../createStructuredDataBuilders';

const SITE_URL = 'https://tronrelic.com';

describe('createStructuredDataBuilders', () => {
    const builders = createStructuredDataBuilders(SITE_URL);

    it('makes breadcrumb paths absolute, writing the home step as the bare origin', () => {
        const data = builders.breadcrumb([
            { name: 'Home', url: '/' },
            { name: 'Blog', url: '/zh/blog' },
            { name: 'Post', url: 'https://tronrelic.com/zh/blog/post' }
        ]);

        expect(data).toEqual({
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            'itemListElement': [
                { '@type': 'ListItem', 'position': 1, 'name': 'Home', 'item': 'https://tronrelic.com' },
                { '@type': 'ListItem', 'position': 2, 'name': 'Blog', 'item': 'https://tronrelic.com/zh/blog' },
                { '@type': 'ListItem', 'position': 3, 'name': 'Post', 'item': 'https://tronrelic.com/zh/blog/post' }
            ]
        });
    });

    it('still writes nothing for a trail shorter than two steps', () => {
        expect(builders.breadcrumb([{ name: 'Home', url: '/' }])).toBeNull();
    });

    it('names the site-wide organization as publisher', () => {
        expect(builders.publisher()).toEqual({
            '@type': 'Organization',
            '@id': 'https://tronrelic.com/#organization',
            'name': 'TronRelic',
            'url': SITE_URL
        });
    });

    it('resolves an article against the bound site URL', () => {
        const data = builders.article({
            title: 'USDT0 explained',
            path: '/zh/blog/usdt0',
            datePublished: '2026-11-01T00:00:00.000Z',
            dateModified: '2026-11-02T00:00:00.000Z',
            image: '/plugins/trp-blog/usdt0.png'
        });

        expect(data).toMatchObject({
            '@type': 'Article',
            'headline': 'USDT0 explained',
            'url': 'https://tronrelic.com/zh/blog/usdt0',
            'image': 'https://tronrelic.com/plugins/trp-blog/usdt0.png',
            'publisher': { '@id': 'https://tronrelic.com/#organization' },
            'mainEntityOfPage': { '@id': 'https://tronrelic.com/zh/blog/usdt0' }
        });
    });

    it('resolves a tool page against the bound site URL', () => {
        const data = builders.webApplication({
            title: 'Energy calculator',
            path: '/tools/energy',
            dateModified: '2026-11-02T00:00:00.000Z'
        });

        expect(data).toMatchObject({
            '@type': 'WebApplication',
            'url': 'https://tronrelic.com/tools/energy',
            'publisher': { '@id': 'https://tronrelic.com/#organization' }
        });
    });

    it('resolves each listed article against the bound site URL', () => {
        const data = builders.articleList([
            { title: 'First', href: '/blog/first', updatedAt: '2026-11-02T00:00:00.000Z' }
        ]);

        expect(data).toEqual({
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            itemListElement: [
                {
                    '@type': 'ListItem',
                    position: 1,
                    name: 'First',
                    url: 'https://tronrelic.com/blog/first',
                    dateModified: '2026-11-02T00:00:00.000Z'
                }
            ]
        });
    });
});
