/// <reference types="vitest" />

/**
 * Page heading tests for CMS pages.
 *
 * A CMS page must go out with exactly one `<h1>`. These pin both halves of
 * that: a body with no first-level heading gets the page's title as one, and
 * a body that already has one is left alone, so a page never carries two.
 */

import { describe, it, expect } from 'vitest';
import { resolvePageHeading } from '../resolvePageHeading';

describe('resolvePageHeading', () => {
    it('returns the title for a body with no first-level heading', () => {
        const html = '<p>Last updated: November 14, 2026</p><h2>Who we are</h2><p>TronRelic is an analytics site.</p>';

        expect(resolvePageHeading(html, 'Privacy Policy')).toBe('Privacy Policy');
    });

    it('returns null when the body already has a first-level heading', () => {
        const html = '<h1>TRON Energy Calculator</h1><p>Estimate how much energy your transactions use.</p>';

        expect(resolvePageHeading(html, 'TRON Energy Calculator | Estimate Energy & TRX Burn Cost')).toBeNull();
    });

    it('recognizes a first-level heading that carries attributes or sits below other content', () => {
        const html = '<p>Intro</p><tr-widget data-type="tools:stake-calculator"></tr-widget><h1 id="stake">Stake Calculator</h1>';

        expect(resolvePageHeading(html, 'TRON Staking Calculator')).toBeNull();
    });

    it('recognizes a first-level heading written in upper case', () => {
        expect(resolvePageHeading('<H1>Contact TronRelic</H1>', 'Contact TronRelic')).toBeNull();
    });

    /**
     * `<h2>`, `<header>`, and `<hr>` all start with the same two characters
     * as `<h1>`. Reading any of them as the page heading would leave the page
     * without one, which is the defect this function exists to fix.
     */
    it('does not take a lower heading or another element starting with h for a first-level heading', () => {
        const html = '<header>Notes</header><hr><h2>Three ways to pay for a transfer</h2><h3>Burn TRX</h3>';

        expect(resolvePageHeading(html, 'How to Get Energy in TronLink')).toBe('How to Get Energy in TronLink');
    });

    /**
     * The markdown renderer escapes `<` in body text but leaves it alone
     * inside an attribute value, so a link title or image alt text an author
     * wrote as `<h1` reaches this function as literal text. Reading it as a
     * heading would leave the page with no `<h1>` at all.
     */
    it('does not take first-level heading text inside an attribute for a heading', () => {
        const html = '<p><a href="https://example.com" title="<h1 fake">docs</a></p><p><img src="/x.png" alt="<h1> alt"></p>';

        expect(resolvePageHeading(html, 'How to Get Energy in TronLink')).toBe('How to Get Energy in TronLink');
    });

    it('trims the title it returns', () => {
        expect(resolvePageHeading('<p>Body</p>', '  Terms of Use  ')).toBe('Terms of Use');
    });

    it('returns null when there is no title to use', () => {
        expect(resolvePageHeading('<p>Body</p>', undefined)).toBeNull();
        expect(resolvePageHeading('<p>Body</p>', null)).toBeNull();
        expect(resolvePageHeading('<p>Body</p>', '   ')).toBeNull();
    });
});
