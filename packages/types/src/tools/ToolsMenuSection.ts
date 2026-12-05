/**
 * @fileoverview The type of a `/tools` landing page section heading.
 *
 * A plugin may only import types from core, so it cannot read
 * `TOOLS_MENU_SECTIONS` at run time. It writes the heading as a string and
 * checks it against this type, as in
 * `section: 'Safety checks' satisfies ToolsMenuSection`, so a misspelled
 * heading fails to compile instead of opening a section of its own.
 */

import type { TOOLS_MENU_SECTIONS } from './TOOLS_MENU_SECTIONS.js';

/**
 * One of the headings in `TOOLS_MENU_SECTIONS`.
 */
export type ToolsMenuSection = typeof TOOLS_MENU_SECTIONS[keyof typeof TOOLS_MENU_SECTIONS];
