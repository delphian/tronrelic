/**
 * @fileoverview What visitors did after viewing one page.
 *
 * Why it exists: the landing-page figures say where visits start, and the page
 * figures say what was viewed, but neither says what people did next. This is
 * the shape the traffic module's page flow read returns to the
 * `/system/traffic` Analytics tab and to the page flow AI tool.
 */

import type { IPageFlowGoal } from './IPageFlowGoal.js';
import type { IPageFlowStep } from './IPageFlowStep.js';
import type { PageFlowScope } from './PageFlowScope.js';

/**
 * The visits that viewed one page in a window, and where they went from it.
 *
 * Visits follow the traffic module's session rule: a run of page views from
 * one browser with gaps under 30 minutes, counted in the window where it
 * started. Repeat views of the chosen page, such as a reload, are not treated
 * as moving on.
 */
export interface IPageFlow {
    /** The page followed, exactly as stored, such as `/`. */
    path: string;

    /** Which visits were followed. */
    scope: PageFlowScope;

    /** Visits followed. */
    sessions: number;

    /** Distinct browsers behind those visits. */
    visitors: number;

    /** Visits that viewed no other page after the chosen one. */
    exits: number;

    /** The first different page each visit went to, most visits first. Leaves out the visits counted in `exits`. */
    next: IPageFlowStep[];

    /** Every different page reached later in the visit, most visits first. A visit counts once per page. */
    reached: IPageFlowStep[];

    /** Goals reached from the first view of the chosen page until the visit ended, most events first. */
    goals: IPageFlowGoal[];
}
