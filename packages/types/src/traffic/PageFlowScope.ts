/**
 * @fileoverview Which visits a page flow read follows.
 *
 * Why it exists: "where do people go from this page" has two useful answers.
 * One follows only the visits that started on the page, which is what an
 * operator means when a page is a common landing page. The other follows every
 * visit that viewed the page at any point, which is what they mean for a page
 * people reach by clicking through. The backend read, the AI tool, and the
 * admin panel all take this value, so they share one definition.
 */

/**
 * `entry` follows visits whose first page was the chosen page, leaving out
 * visits resumed in an idle tab after the 30-minute gap, the same visits the
 * landing-page figures leave out. `any` follows every visit that viewed the
 * page, starting from the first time it was viewed in that visit.
 */
export type PageFlowScope = 'entry' | 'any';
