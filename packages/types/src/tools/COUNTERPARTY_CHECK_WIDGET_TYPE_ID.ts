/**
 * @fileoverview Widget-type id of the embeddable counterparty check.
 *
 * The tools module registers the check as a widget type under this id so a
 * CMS page can embed it with a ` ```widget ` block, and the frontend widget
 * registry keys the check's component on the same string. One constant keeps
 * the two sides from drifting apart.
 */

/**
 * Widget-type id the tools module registers the counterparty check under.
 * Follows the `<owner-id>:<widget-name>` convention, with the tools module as
 * the owner.
 */
export const COUNTERPARTY_CHECK_WIDGET_TYPE_ID = 'tools:counterparty-check';
