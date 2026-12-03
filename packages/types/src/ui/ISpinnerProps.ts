/**
 * Published props contract for the `Spinner` busy indicator exposed to
 * plugins on `context.ui.Spinner`.
 *
 * The shape is part of the platform's public surface, so it is declared once
 * here and the component's own props extend it. A second hand-written copy in
 * `IUIComponents` would be free to drift from what the component accepts.
 */

/**
 * The `Spinner` surface published to plugins.
 */
export interface ISpinnerProps {
    /**
     * Width and height in pixels. Defaults to 18, the size of an icon in a
     * button, so a spinner standing in for a button icon takes its place
     * without moving the label.
     */
    size?: number;

    /**
     * Text announced to screen readers while the spinner shows, such as
     * "Loading transfers". Leave it out when the spinner sits inside a control
     * that already says it is busy, such as a `Button` with `loading` set; the
     * spinner is then hidden from screen readers so the state is not announced
     * twice.
     */
    label?: string;

    /** Extra class for positioning, such as a margin in the caller's layout. */
    className?: string;
}
