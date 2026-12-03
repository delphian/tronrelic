/**
 * @fileoverview The shared busy indicator: a turning circle shown while work
 * the user started is in progress.
 *
 * It exists so that every busy state on the site turns at the same speed and
 * treats reduced motion the same way, instead of each component declaring its
 * own keyframes. `Button` shows it in place of its icon while `loading` is set,
 * and plugins receive it as `context.ui.Spinner`.
 *
 * Use it only for work the user triggered. The main content of a page arrives
 * with the server-rendered HTML and never shows a spinner on first render.
 */

import { LoaderCircle } from 'lucide-react';
import type { ISpinnerProps } from '@/types';
import { cn } from '../../../lib/cn';
import styles from './Spinner.module.scss';

/** Icon size in pixels when the caller passes none: the size of a button icon. */
const DEFAULT_SIZE = 18;

/**
 * Turning busy indicator.
 *
 * With a `label`, the wrapper is a `role="status"` region holding the label as
 * hidden text, so a screen reader announces it when the spinner appears. With
 * no label the spinner is decorative and hidden from screen readers, which is
 * the right shape inside a control that already reports that it is busy.
 *
 * @example
 * ```tsx
 * <Spinner label="Loading transfers" />
 * ```
 *
 * @param props - The published spinner props.
 * @param props.size - Width and height in pixels.
 * @param props.label - Text announced to screen readers, if any.
 * @param props.className - Extra class for the caller's layout.
 * @returns The turning icon, with its announcement when a label is given.
 */
export function Spinner({ size = DEFAULT_SIZE, label, className }: ISpinnerProps) {
    return (
        <span className={cn(styles.spinner, className)} role={label ? 'status' : undefined}>
            <LoaderCircle size={size} aria-hidden="true" focusable="false" />
            {label && <span className={styles.sr_only}>{label}</span>}
        </span>
    );
}
