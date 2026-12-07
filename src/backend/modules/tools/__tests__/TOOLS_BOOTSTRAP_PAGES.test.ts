/// <reference types="vitest" />

/**
 * @fileoverview Unit tests for the CMS pages the tools module offers.
 *
 * Listing and creating them is the pages module's shared bootstrap service,
 * tested in `page-bootstrap.service.test.ts`. What belongs to this module is
 * what each proposed page says. Each page is the only thing served at its
 * tool's address, so its body must embed the tool.
 */

import { describe, it, expect } from 'vitest';
import { TOOLS_BOOTSTRAP_PAGES } from '../services/TOOLS_BOOTSTRAP_PAGES.js';
import { TOOL_PAGES, TOOLS_CATEGORY_PATH } from '../services/TOOL_PAGES.js';

describe('TOOLS_BOOTSTRAP_PAGES', () => {
    it('proposes a page whose body embeds the calculator widget at its default address', () => {
        const { proposal } = TOOLS_BOOTSTRAP_PAGES[0];

        expect(proposal.slug).toBe('/tools/stake-calculator');
        expect(proposal.source).toBe('tools-module');
        expect(proposal.body).toContain('```widget\n{"type":"tools:stake-calculator","config":{},"required":true}\n```');
    });

    it('proposes the staking rewards page with its calculator widget at its default address', () => {
        const { proposal } = TOOLS_BOOTSTRAP_PAGES[1];

        expect(proposal.slug).toBe('/tools/staking-rewards');
        expect(proposal.source).toBe('tools-module');
        expect(proposal.body).toContain('```widget\n{"type":"tools:staking-rewards","config":{},"required":true}\n```');
    });

    it('proposes the energy estimator page with its estimator widget at its default address', () => {
        const { proposal } = TOOLS_BOOTSTRAP_PAGES[2];

        expect(proposal.slug).toBe('/tools/energy-estimator');
        expect(proposal.source).toBe('tools-module');
        expect(proposal.body).toContain('```widget\n{"type":"tools:energy-estimator","config":{},"required":true}\n```');
    });

    it('proposes the timestamp converter page with its converter widget at its default address', () => {
        const { proposal } = TOOLS_BOOTSTRAP_PAGES[3];

        expect(proposal.slug).toBe('/tools/timestamp-converter');
        expect(proposal.source).toBe('tools-module');
        expect(proposal.body).toContain('```widget\n{"type":"tools:timestamp-converter","config":{},"required":true}\n```');
    });

    it('proposes the address converter page with its converter widget at its default address', () => {
        const { proposal } = TOOLS_BOOTSTRAP_PAGES[4];

        expect(proposal.slug).toBe('/tools/address-converter');
        expect(proposal.source).toBe('tools-module');
        expect(proposal.body).toContain('```widget\n{"type":"tools:address-converter","config":{},"required":true}\n```');
    });

    it('proposes the address generator page with its generator widget at its default address', () => {
        const { proposal } = TOOLS_BOOTSTRAP_PAGES[5];

        expect(proposal.slug).toBe('/tools/address-generator');
        expect(proposal.source).toBe('tools-module');
        expect(proposal.body).toContain('```widget\n{"type":"tools:address-generator","config":{},"required":true}\n```');
    });

    it('proposes the signature verifier page with its verifier widget at its default address', () => {
        const { proposal } = TOOLS_BOOTSTRAP_PAGES[6];

        expect(proposal.slug).toBe('/tools/signature-verifier');
        expect(proposal.source).toBe('tools-module');
        expect(proposal.body).toContain('```widget\n{"type":"tools:signature-verifier","config":{},"required":true}\n```');
    });

    it('proposes the approval checker page with its checker widget at its default address', () => {
        const { proposal } = TOOLS_BOOTSTRAP_PAGES[7];

        expect(proposal.slug).toBe('/tools/approval-checker');
        expect(proposal.source).toBe('tools-module');
        expect(proposal.body).toContain('```widget\n{"type":"tools:approval-checker","config":{},"required":true}\n```');
    });

    it('proposes the Address Origins page with its tracer widget at its default address', () => {
        const { proposal } = TOOLS_BOOTSTRAP_PAGES[8];

        expect(proposal.slug).toBe('/tools/address-origins');
        expect(proposal.source).toBe('tools-module');
        expect(proposal.body).toContain('```widget\n{"type":"tools:address-origins","config":{},"required":true}\n```');
    });

    it('proposes the counterparty check page with its check widget at its default address', () => {
        const { proposal } = TOOLS_BOOTSTRAP_PAGES[9];

        expect(proposal.slug).toBe('/tools/counterparty-check');
        expect(proposal.source).toBe('tools-module');
        expect(proposal.body).toContain('```widget\n{"type":"tools:counterparty-check","config":{},"required":true}\n```');
    });

    /**
     * The form states how many days a check covers, read from stored chain
     * data. A number of days written into the page text would be wrong as
     * soon as the retention setting changed.
     */
    it('proposes the fees paid page with its check widget at its default address, naming no number of days', () => {
        const { proposal } = TOOLS_BOOTSTRAP_PAGES[10];

        expect(proposal.slug).toBe('/tools/fees-paid');
        expect(proposal.source).toBe('tools-module');
        expect(proposal.body).toContain('```widget\n{"type":"tools:fees-paid","config":{},"required":true}\n```');
        expect(`${proposal.body} ${proposal.description}`).not.toMatch(/\d+\s+days/i);
    });

    /**
     * Every tool address belongs to a CMS page, so a tool with no entry here
     * would have no way to get a page and would answer 404 for good.
     */
    it('offers a page for every tool in the Tools menu', () => {
        const slugs = TOOLS_BOOTSTRAP_PAGES.map((item) => item.proposal.slug);

        for (const page of TOOL_PAGES) {
            expect(slugs).toContain(page.url);
        }
    });

    /**
     * The pages module describes a page as a `WebApplication` only when its
     * body has a required embed. Without the flag each tool page goes out to
     * search engines as an `Article`.
     */
    it('marks every tool embed required', () => {
        for (const { proposal } of TOOLS_BOOTSTRAP_PAGES) {
            expect(proposal.body).toContain('"required":true');
        }
    });

    it('gives every entry its own id', () => {
        const ids = TOOLS_BOOTSTRAP_PAGES.map((item) => item.id);

        expect(new Set(ids).size).toBe(ids.length);
    });

    /**
     * A tool page's breadcrumb reads Home, Tools only while the page is
     * placed under the Tools root. A proposal that named no root would
     * create a page that shows Home and itself until an admin placed it by
     * hand, which is the step this field exists to remove.
     */
    it('proposes every page under the Tools root', () => {
        for (const { proposal } of TOOLS_BOOTSTRAP_PAGES) {
            expect(proposal.rootUrl).toBe(TOOLS_CATEGORY_PATH);
        }
        expect(TOOLS_CATEGORY_PATH).toBe('/tools');
    });
});
