'use client';

import { isValidElement, type ButtonHTMLAttributes, type PropsWithChildren, type ReactNode } from 'react';
import { cn } from '../../../lib/cn';
import { useTranslation } from '../../../modules/localization/hooks/useTranslation';
import { Spinner } from '../Spinner';
import styles from './Button.module.scss';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'warning';
type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

/**
 * ButtonProps interface defines the properties available for the Button component.
 *
 * Extends standard button attributes to support visual variants, size options,
 * icon integration, and loading states for consistent interactive controls.
 */
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    /**
     * Visual style variant
     * @default 'primary'
     */
    variant?: ButtonVariant;
    /**
     * Size variant. Leave it unset so the button takes the default step of
     * the region it sits in: `md` normally, and `sm` inside a
     * `data-density="compact"` region such as an admin page. Pass a step only
     * to hold the button at that size everywhere.
     */
    size?: ButtonSize;
    /**
     * Optional icon to display before the button text
     */
    icon?: ReactNode;
    /**
     * Marks work the user started as in progress. The button is disabled, a
     * turning spinner takes the icon's place (or sits before the label when
     * there is no icon), the label stays as it is, and screen readers hear
     * "Working".
     * @default false
     */
    loading?: boolean;
}

/**
 * Maps variant prop values to their corresponding CSS Module class names.
 * Controls the visual style and color scheme of the button.
 */
const variantClass: Record<ButtonVariant, string> = {
    primary: `${styles.btn} ${styles['btn--primary']}`,
    secondary: `${styles.btn} ${styles['btn--secondary']}`,
    ghost: `${styles.btn} ${styles['btn--ghost']}`,
    danger: `${styles.btn} ${styles['btn--danger']}`,
    warning: `${styles.btn} ${styles['btn--warning']}`
};

/**
 * Maps size prop values to their corresponding CSS Module class names.
 * Controls the padding, height, and font size of the button. A button with no
 * `size` takes none of these and keeps the base rule's density-selected
 * default.
 */
const sizeClass: Record<ButtonSize, string> = {
    xs: styles['btn--xs'],
    sm: styles['btn--sm'],
    md: styles['btn--md'],
    lg: styles['btn--lg']
};

/**
 * Spinner size for each size step, used when the button has no icon whose
 * size can be read. Matches the icon sizes callers pass at each step, so the
 * spinner sits in the line the way an icon would.
 */
const spinnerSizeForStep: Record<ButtonSize, number> = {
    xs: 14,
    sm: 16,
    md: 18,
    lg: 18
};

/**
 * Pick the spinner size for a loading button. The spinner takes the icon's
 * place, so it copies the icon's declared `size` when there is one, which
 * keeps the button the same width while it is busy.
 *
 * @param icon - The icon the caller passed, if any.
 * @param size - The button's size step, if the caller set one.
 * @returns The spinner's width and height in pixels.
 */
function spinnerSize(icon: ReactNode, size: ButtonSize | undefined): number {
    const declared = isValidElement<{ size?: unknown }>(icon) ? icon.props.size : undefined;
    return typeof declared === 'number' ? declared : spinnerSizeForStep[size ?? 'md'];
}

/**
 * Button Component
 *
 * A versatile interactive button component that provides consistent styling,
 * multiple visual variants, size options, and built-in loading states. Supports
 * icon integration and follows accessibility best practices with proper focus
 * management and disabled state handling.
 *
 * The loading state disables the button so a second press cannot start the
 * work again, and swaps the icon for the shared `Spinner` so the visitor can
 * see the work is still running. The label stays unchanged: replacing it with
 * fixed text made the button change width and put untranslated English on
 * translated pages. Screen readers get "Working" through a status region that
 * is always present and filled only while loading, plus `aria-busy`.
 *
 * An icon with no children is a supported shape — a toolbar or table-row control
 * labelled by `aria-label` alone. Such a button renders no label span:
 * emitting it unconditionally would leave an empty element behind, and because
 * `.btn` sets `gap`, that empty span pushes the glyph off centre and widens the
 * control for no visible reason. The status span is exempt, because it is
 * positioned absolutely and so takes no part in the flex layout or its gap.
 *
 * @example
 * ```tsx
 * <Button variant="primary" size="lg">
 *   Save Changes
 * </Button>
 * ```
 *
 * @example
 * ```tsx
 * <Button variant="ghost" icon={<SearchIcon />} loading={isSearching}>
 *   Search
 * </Button>
 * ```
 *
 * @param props - Button component properties including variant, size, and loading state
 * @returns A styled button element with consistent interactive behavior
 */
export function Button({
    children,
    className,
    variant = 'primary',
    size,
    icon,
    loading = false,
    disabled,
    ...props
}: PropsWithChildren<ButtonProps>) {
    const { t } = useTranslation();
    const isDisabled = disabled || loading;
    // Looked up on every render, not only while loading: translators see the
    // keys the server reports while rendering, and no server render has a
    // button in its loading state.
    const workingText = t('ui.button.working', 'Working…');

    // Whether the label span would contain anything worth rendering. A
    // conditional child (`{cond && <span/>}`) arrives as `false` and an absent
    // one as `undefined`; both would otherwise produce an empty span that `gap`
    // still spaces away from the icon.
    const hasLabel = children !== undefined && children !== null && children !== false && children !== '';
    const leading = loading ? <Spinner size={spinnerSize(icon, size)} /> : icon;

    return (
        <button
            className={cn(
                variantClass[variant],
                size && sizeClass[size],
                loading && styles['btn--loading'],
                className
            )}
            disabled={isDisabled || undefined}
            aria-busy={loading || undefined}
            {...props}
        >
            {leading && <span className={styles.btn__icon}>{leading}</span>}
            {hasLabel && <span>{children}</span>}
            <span className={styles.btn__status} role="status">{loading ? workingText : ''}</span>
        </button>
    );
}
