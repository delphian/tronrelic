/**
 * @fileoverview Widget-type id of the embeddable fees paid check.
 *
 * The tools module registers the check as a widget type under this id so a
 * CMS page can embed it with a ` ```widget ` block, and the frontend widget
 * registry keys the check's component on the same string. One constant keeps
 * the two sides from drifting apart.
 */

/**
 * Widget-type id the tools module registers the fees paid check under.
 * Follows the `<owner-id>:<widget-name>` convention, with the tools module as
 * the owner.
 */
export const FEES_PAID_WIDGET_TYPE_ID = 'tools:fees-paid';
